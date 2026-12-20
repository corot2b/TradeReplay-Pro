// Local OpenCode CLI bridge for Backframe AI (Atlas).
// Runs the locally installed `opencode` binary with free models only, so chat works
// without any OpenRouter API key and without OpenRouter's daily free-route cap.
// No server is started at import time: the binary is only spawned when the AI is used.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_OPENCODE_MODEL = 'opencode/deepseek-v4.1-flash-free';

// Known free OpenCode Zen models (also the offline fallback list). The live list is
// read from `opencode models` and filtered again so paid models can never be picked.
export const FREE_OPENCODE_MODELS = [
  ['opencode/deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash (Free)'],
  ['opencode/big-pickle', 'Big Pickle (Free)'],
  ['opencode/flint-v1.1-free', 'Flint V1.1 (Free)'],
  ['opencode/hy4-flash-free', 'HY4 Flash (Free)'],
  ['opencode/iceman-free', 'Iceman (Free)'],
  ['opencode/mimo-v2.6-flash-free', 'MiMo V2.6 Flash (Free)'],
  ['opencode/muse-ember-1.1-free', 'Muse Ember 1.1 (Free)'],
  ['opencode/nemotron-3.5-lightning-free', 'Nemotron 3.5 Lightning (Free)'],
  ['opencode/nemotron-3.5-super-vl-free', 'Nemotron 3.5 Super VL (Free)'],
  ['opencode/subq-savant-1.4-free', 'SubQ Savant 1.4 (Free)'],
];

const FALLBACK_LABELS = new Map(FREE_OPENCODE_MODELS);
const ANSI_RE = /\x1b\[[0-9;]*m/g;
const AUTH_TTL_MS = 60 * 1000;
const STATUS_TTL_MS = 5 * 60 * 1000;

export class OpenCodeError extends Error {
  constructor(message, { status = 502, code = 'opencode_error', detail = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** True only for free OpenCode models (paid OpenRouter/Zen models are rejected). */
export function isFreeOpenCodeModel(id) {
  const s = String(id || '').trim();
  if (!s.startsWith('opencode/')) return false;
  const name = s.slice('opencode/'.length).toLowerCase();
  if (!name || name.includes(':')) return false;
  return /(?:^|[-_.])free(?:$|[-_.])/.test(name) || name === 'big-pickle';
}

/** Coerce any model id to a valid free OpenCode model (default when not free). */
export function normalizeOpenCodeModel(id) {
  const s = String(id || '').trim();
  return isFreeOpenCodeModel(s) ? s : DEFAULT_OPENCODE_MODEL;
}

export function openCodeModelLabel(id) {
  const key = String(id || '').trim();
  if (FALLBACK_LABELS.has(key)) return FALLBACK_LABELS.get(key);
  const name = key.replace(/^opencode\//, '').replace(/[-_]+/g, ' ').trim();
  if (!name) return key;
  const pretty = name
    .split(' ')
    .map((tok) => {
      const low = tok.toLowerCase();
      if (low === 'free') return '(Free)';
      if (low === 'vl') return 'VL';
      if (/^v\d/i.test(tok)) return `V${tok.slice(1)}`;
      if (/^(gpt|llm|ai|hy|mimo|subq|deepseek)$/i.test(tok)) {
        if (low === 'deepseek') return 'DeepSeek';
        if (low === 'mimo') return 'MiMo';
        if (low === 'subq') return 'SubQ';
        if (low === 'hy') return 'HY';
        return tok.toUpperCase();
      }
      return tok.charAt(0).toUpperCase() + tok.slice(1);
    })
    .join(' ')
    .replace(/\s+\(Free\)$/, ' (Free)');
  return FALLBACK_LABELS.has(key) ? FALLBACK_LABELS.get(key) : pretty;
}

function fallbackModelList() {
  return FREE_OPENCODE_MODELS.map(([id, label]) => ({ id, label }));
}

function parseModelIds(stdout) {
  const ids = [];
  const seen = new Set();
  for (const rawLine of String(stdout || '').replace(ANSI_RE, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const first = line.split(/\s+/)[0];
    if (!first || !first.includes('/')) continue;
    if (!isFreeOpenCodeModel(first) || seen.has(first)) continue;
    seen.add(first);
    ids.push(first);
  }
  return ids;
}

function candidateBins() {
  const home = process.env.HOME || os.homedir();
  const custom = String(process.env.OPENCODE_BIN || '').trim();
  const list = [
    custom,
    'opencode',
    home ? path.join(home, '.opencode', 'bin', 'opencode') : '',
    home ? path.join(home, '.local', 'bin', 'opencode') : '',
    '/data/user/0/ai.antigem/files/usr/bin/opencode',
    '/usr/local/bin/opencode',
    '/usr/bin/opencode',
  ];
  return [...new Set(list.filter(Boolean))];
}

function spawnCapture(bin, args, { input = null, timeoutMs = 20000, env = process.env, maxBytes = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
        windowsHide: true,
      });
    } catch (err) {
      err.code = err.code || 'SPAWN_FAILED';
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      const err = new Error(`opencode timed out after ${Math.round(timeoutMs / 1000)}s`);
      err.code = 'OPENCODE_TIMEOUT';
      finish(reject, err);
    }, Math.max(1000, timeoutMs));

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > maxBytes) stdout = stdout.slice(-maxBytes);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 128 * 1024) stderr = stderr.slice(-128 * 1024);
    });
    child.on('error', (err) => {
      finish(reject, err);
    });
    child.on('close', (code, signal) => {
      finish(resolve, { code: Number(code), signal: signal || null, stdout, stderr });
    });
    if (input != null) {
      try {
        child.stdin.end(String(input));
      } catch { /* stdin may already be closed */ }
    } else {
      try { child.stdin.end(); } catch { /* ignore */ }
    }
  });
}

function cleanCliError(stdout, stderr, fallback = 'OpenCode request failed.') {
  const errLines = [];
  for (const line of String(stdout || '').replace(ANSI_RE, '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const obj = JSON.parse(t);
      const msg = obj?.error?.message || obj?.error?.data?.message || obj?.error?.name || (typeof obj?.error === 'string' ? obj.error : '');
      if (msg) errLines.push(String(msg));
    } catch { /* ignore */ }
  }
  const stderrClean = String(stderr || '').replace(ANSI_RE, '').trim();
  if (stderrClean) errLines.push(stderrClean.split(/\r?\n/).slice(-3).join(' '));
  const msg = errLines.join(' ').replace(/\s+/g, ' ').trim();
  return (msg || fallback).slice(0, 400);
}

let authCache = null; // { at, value }
let authPromise = null;
let statusCache = null; // { at, value }
let statusPromise = null;

/** Checks whether the OpenCode CLI is installed (no AI request is started). */
export async function getOpenCodeAvailability({ force = false } = {}) {
  const now = Date.now();
  if (!force && authCache && now - authCache.at < AUTH_TTL_MS) return authCache.value;
  if (!force && authPromise) return authPromise;
  authPromise = (async () => {
    const failures = [];
    for (const bin of candidateBins()) {
      try {
        const res = await spawnCapture(bin, ['--version'], { timeoutMs: 8000, maxBytes: 4096 });
        const version = `${res.stdout} ${res.stderr}`.replace(ANSI_RE, '').trim().split(/\r?\n/)[0] || '';
        if (res.code === 0) {
          const value = { available: true, bin, version: version.slice(0, 80), error: null };
          authCache = { at: Date.now(), value };
          return value;
        }
        failures.push(`${bin}: exit ${res.code}`);
      } catch (err) {
        failures.push(`${bin}: ${err?.code === 'ENOENT' ? 'not found' : (err?.message || 'error')}`);
      }
    }
    const value = {
      available: false,
      bin: null,
      version: null,
      error: 'OpenCode CLI was not found on this machine. Install OpenCode (or set OPENCODE_BIN) and restart TradeReplay.',
      detail: failures.slice(0, 2).join('; ') || null,
    };
    authCache = { at: Date.now(), value };
    return value;
  })().finally(() => { authPromise = null; });
  return authPromise;
}

/** Returns availability, free model list and version (cached). */
export async function getOpenCodeStatus({ force = false } = {}) {
  const now = Date.now();
  if (!force && statusCache && now - statusCache.at < STATUS_TTL_MS) return statusCache.value;
  if (!force && statusPromise) return statusPromise;
  statusPromise = (async () => {
    const auth = await getOpenCodeAvailability({ force });
    if (!auth.available) {
      const value = {
        available: false,
        version: null,
        models: fallbackModelList(),
        defaultModel: DEFAULT_OPENCODE_MODEL,
        error: auth.error,
        detail: auth.detail || null,
      };
      statusCache = { at: Date.now(), value };
      return value;
    }
    let ids = [];
    let modelsError = null;
    try {
      const res = await spawnCapture(auth.bin, ['models'], { timeoutMs: 20000, maxBytes: 512 * 1024 });
      if (res.code === 0) ids = parseModelIds(res.stdout);
      else modelsError = cleanCliError(res.stdout, res.stderr, `opencode models exited with code ${res.code}`);
    } catch (err) {
      modelsError = err?.message || 'Could not list OpenCode models.';
    }
    const models = ids.length
      ? ids.map((id) => ({ id, label: openCodeModelLabel(id) }))
      : fallbackModelList();
    const defaultModel = models.some((m) => m.id === DEFAULT_OPENCODE_MODEL)
      ? DEFAULT_OPENCODE_MODEL
      : (models[0]?.id || DEFAULT_OPENCODE_MODEL);
    const value = {
      available: true,
      version: auth.version,
      models,
      defaultModel,
      error: null,
      modelsError: modelsError || null,
    };
    statusCache = { at: Date.now(), value };
    return value;
  })().finally(() => { statusPromise = null; });
  return statusPromise;
}

function parseRunOutput(stdout, maxChars = 120000) {
  const texts = [];
  const errors = [];
  const plain = [];
  for (const rawLine of String(stdout || '').replace(ANSI_RE, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!line.startsWith('{')) {
      plain.push(line);
      continue;
    }
    let obj;
    try { obj = JSON.parse(line); } catch { plain.push(line); continue; }
    if (!obj || typeof obj !== 'object') continue;
    if (obj.type === 'text' && typeof obj.part?.text === 'string') {
      texts.push(obj.part.text);
    } else if (obj.type === 'error') {
      const msg = obj.error?.message || obj.error?.data?.message || obj.error?.name || (typeof obj.error === 'string' ? obj.error : '');
      if (msg) errors.push(String(msg));
    }
  }
  const text = (texts.join('') || plain.join('\n')).trim();
  return { text: text.slice(0, maxChars), error: errors.join(' ').trim() };
}

/**
 * Runs a single completion through the local OpenCode CLI.
 * Only free models are accepted. The prompt is sent over stdin (never exposed in argv).
 */
export async function runOpenCode({ model = DEFAULT_OPENCODE_MODEL, prompt = '', timeoutMs = 120000, cwd = null } = {}) {
  const chosen = normalizeOpenCodeModel(model);
  if (String(model || '').trim() && !isFreeOpenCodeModel(model)) {
    throw new OpenCodeError('Only free OpenCode models can be used.', { status: 400, code: 'model_not_free' });
  }
  const auth = await getOpenCodeAvailability();
  if (!auth.available) {
    throw new OpenCodeError(auth.error, { status: 503, code: 'opencode_unavailable', detail: auth.detail });
  }
  const tmpRoot = process.env.TMPDIR || os.tmpdir() || '/data/data';
  let workDir = cwd;
  if (!workDir) {
    workDir = path.join(tmpRoot, 'tradereplay-atlas-opencode');
    try { mkdirSync(workDir, { recursive: true }); } catch { workDir = tmpRoot; }
  }
  const args = [
    'run',
    '--model', chosen,
    '--format', 'json',
    '--title', 'TradeReplay Atlas',
    '--archived',
  ];
  let res;
  try {
    res = await spawnCapture(auth.bin, args, {
      input: String(prompt || ''),
      timeoutMs: Math.max(5000, Math.min(Number(timeoutMs) || 120000, 300000)),
      maxBytes: 4 * 1024 * 1024,
    });
  } catch (err) {
    if (err?.code === 'OPENCODE_TIMEOUT') {
      throw new OpenCodeError('OpenCode took too long to reply. Try a shorter question or another free model.', {
        status: 504, code: 'opencode_timeout', detail: err.message,
      });
    }
    throw new OpenCodeError(err?.message || 'Could not start the OpenCode CLI.', { status: 503, code: 'opencode_spawn_failed' });
  }
  const parsed = parseRunOutput(res.stdout);
  const cliError = parsed.error || (res.code !== 0 ? cleanCliError(res.stdout, res.stderr, `OpenCode exited with code ${res.code}`) : '');
  if (cliError && !parsed.text) {
    const lower = cliError.toLowerCase();
    const code = /rate.?limit|quota|too many requests/.test(lower)
      ? 'opencode_rate_limit'
      : /model|not found|unavailable|provider/.test(lower)
        ? 'opencode_model_error'
        : 'opencode_error';
    throw new OpenCodeError(cliError, { status: 502, code, detail: cleanCliError(res.stdout, res.stderr).slice(0, 400) });
  }
  if (!parsed.text) {
    throw new OpenCodeError(cleanCliError(res.stdout, res.stderr, 'OpenCode returned an empty reply.'), {
      status: 502, code: 'opencode_empty_reply',
    });
  }
  return { text: parsed.text, model: chosen, billing: 'free' };
}

/** Clear cached CLI detection (used after changing OPENCODE_BIN / tests). */
export function resetOpenCodeCache() {
  authCache = null;
  authPromise = null;
  statusCache = null;
  statusPromise = null;
}

export function openCodeBinaryExists(bin) {
  if (!bin) return false;
  try { return existsSync(bin); } catch { return false; }
}
