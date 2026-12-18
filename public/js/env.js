// Where stock data comes from. Backframe is a static site; a server is optional.
//
//  'static' (default, e.g. GitHub Pages): crypto straight from the exchanges, no keys.
//           Stocks, ETFs, forex and indices: history from Twelve Data with the visitor's own
//           free key (kept in their browser), live prices from Yahoo's public stream.
//  'server': the optional Backframe server (server.mjs) answered at <apiBase>api/health.
//           Stocks come from Yahoo through it, no key needed.

import { store } from './util.js';
import { FUTURE_BARS_DEFAULT, futureBarsSetting } from './future-times.js';

const listeners = new Set();

export const settings = {
  /** Base URL of an optional Backframe server ('' = the same site the page came from). */
  get apiBase() { return store.get('apiBase', ''); },
  /** The visitor's own Twelve Data API key (stored only in this browser). */
  get tdKey() { return store.get('tdKey', ''); },
  /** Twelve Data requests per minute (8 on the free plan). */
  get tdRate() { return Number(store.get('tdRate', 8)) || 8; },
  /** Visitor's own OANDA v20 API token (static site / fallback, stored only in this browser). */
  get oandaToken() { return store.get('oandaToken', ''); },
  get oandaEnv() { return store.get('oandaEnv', 'auto'); },
  get oandaAccountId() { return store.get('oandaAccountId', ''); },
  /** The clock chart labels use: 'exchange' (the default), 'local', 'utc' or an IANA zone name. */
  get chartTimeZone() { return store.get('chartTimeZone', 'exchange'); },
  /** Empty bars right of the last candle, with dates on the time axis (issue #31); 0: none. */
  get futureBars() { return futureBarsSetting(store.get('futureBars', FUTURE_BARS_DEFAULT)); },
  set(key, value) {
    store.set(key, value);
    listeners.forEach((fn) => fn(key));
  },
};

export const onSettingsChange = (fn) => listeners.add(fn);

let mode = null;
let detecting = null;
let features = [];
let version = null;
let detectedBase = '';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const LOCAL_CANDIDATES = ['http://127.0.0.1:5173', 'http://localhost:5173'];

const injectedBase = () => (typeof globalThis.__TRADEREPLAY_API__ === 'string' ? globalThis.__TRADEREPLAY_API__.trim() : '');
export const isEmbeddedApp = () => Boolean((injectedBase() || detectedBase) && !settings.apiBase.trim() && typeof location !== 'undefined' && (location.hostname === 'tauri.localhost' || location.protocol === 'tauri:'));

/** Active server URL: explicit setting override first, then embedded Rust engine or auto-detected localhost server. */
export function effectiveApiBase() {
  return settings.apiBase.trim() || injectedBase() || detectedBase;
}

export const isRemoteServer = () => Boolean(effectiveApiBase());

/** URL of an endpoint on the optional server. */
export function apiUrl(path) {
  const base = effectiveApiBase();
  return base ? `${base.replace(/\/+$/, '')}/${path}` : path;
}

async function probeHealth(url, timeoutMs = 1500) {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json().catch(() => null);
  if (j?.app !== 'tradereplay' && j?.app !== 'tradereplay-pro') throw new Error('not tradereplay');
  return j;
}

async function resolveTauriUrl() {
  try {
    const invoke = globalThis.__TAURI__?.core?.invoke || globalThis.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === 'function') {
      const url = await invoke('get_server_url');
      if (typeof url === 'string' && url.trim()) return url.trim();
    }
  } catch {}
  return '';
}

/** Resolves to 'server' or 'static'. Auto-discovers embedded Rust engine or localhost:5173. */
export function dataMode() {
  if (!detecting) {
    detecting = (async () => {
      const configured = settings.apiBase.trim();
      if (!configured && !injectedBase()) {
        const tauriUrl = await resolveTauriUrl();
        if (tauriUrl) globalThis.__TRADEREPLAY_API__ = tauriUrl;
      }
      try {
        const j = await probeHealth(apiUrl('api/health'), 2200);
        mode = 'server';
        features = Array.isArray(j?.features) ? j.features : [];
        version = mode === 'server' && typeof j.version === 'string' ? j.version.slice(0, 20) : null;
        return mode;
      } catch {
        // Fall through to local server discovery on remote static hosts (e.g. GitHub Pages)
      }
      const onLoopback = typeof location !== 'undefined' && LOOPBACK_HOSTS.has(location.hostname);
      if (!configured && !onLoopback && (globalThis.__TAURI__ || globalThis.__TAURI_INTERNALS__)) {
        try {
          const results = await Promise.allSettled(
            LOCAL_CANDIDATES.map(async (base) => ({ base, j: await probeHealth(`${base}/api/health`, 1400) })),
          );
          const hit = results.find((r) => r.status === 'fulfilled')?.value;
          if (!hit) throw new Error('offline');
          detectedBase = hit.base;
          mode = 'server';
          features = Array.isArray(hit.j?.features) ? hit.j.features : [];
          version = typeof hit.j?.version === 'string' ? hit.j.version.slice(0, 20) : null;
          return mode;
        } catch {
          detectedBase = '';
        }
      }
      mode = 'static';
      features = [];
      version = null;
      return mode;
    })();
  }
  return detecting;
}

export const isServerMode = () => mode === 'server';

/** Re-runs server/loopback health detection (useful after starting start.sh or changing Server URL). */
export async function reprobeDataMode() {
  mode = null;
  detecting = null;
  detectedBase = '';
  return dataMode();
}
/** Whether the server (once dataMode() has answered) offers a feature, e.g. 'bitstamp'. */
export const serverHas = (feature) => mode === 'server' && features.includes(feature);

/**
 * This page's version, as its own server reports it (the desktop app, `npm start`), or null when
 * unknown. A server elsewhere (apiBase) may run a different version than this page.
 */
export const appVersion = () => (settings.apiBase.trim() ? null : version);
/**
 * Whether this page's own server keeps downloaded history (js/history.js). Only for the server the
 * page came from: its history endpoints answer nothing else.
 */
export const hasHistory = () => mode === 'server' && features.includes('history') && (!isRemoteServer() || isEmbeddedApp());
