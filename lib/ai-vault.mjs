// Server-side encrypted AI Vault file (<dataDir>/ai-vault.enc).
// Stores the OpenRouter API key, selected model, trader name, language preference,
// chat history, and AI coaching memories strictly as AES-256-GCM ciphertext.
// Key derivation: scrypt(passcode, random 16-byte salt) -> 32-byte key (kept in memory only while unlocked).

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_OPENCODE_MODEL, isFreeOpenCodeModel, normalizeOpenCodeModel } from './opencode.mjs';
import {
  DEFAULT_OPENCODE_API_ENDPOINT,
  DEFAULT_OPENCODE_API_MODEL,
  defaultModelFor,
  normalizeModelForProvider,
  normalizeOpenCodeApiModel,
  normalizeOpenCodeEndpoint,
  providerKeyFieldName,
} from '../public/js/ai-models.js';

export const AI_VAULT_FORMAT = 'backframe-ai-vault';
export const AI_VAULT_VERSION = 1;
const MAX_MESSAGES = 120;
const MAX_MESSAGE_CHARS = 8000;
const MAX_NOTES = 60;
const MAX_NOTE_CHARS = 400;
const DEFAULT_MODEL = 'openrouter/free';
const DEFAULT_PROVIDER = 'openrouter';
const ALLOWED_PROVIDERS = new Set(['openrouter', 'opencode', 'opencode-api', 'cerebras', 'groq']);
const DEFAULT_LANGUAGE = 'en'; // 'en' | 'auto' | 'hinglish'
const MIN_PASSCODE_LEN = 6;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

const ALLOWED_LANGUAGES = new Set(['auto', 'hinglish', 'en']);
const ALLOWED_ROLES = new Set(['user', 'assistant']);

function cleanStr(val, max = 200) {
  return String(val ?? '').trim().slice(0, max);
}

/** Normalize IPv4/IPv6 client addresses so loopback and IPv4-mapped forms match consistently. */
export function normalizeIp(ip) {
  let s = String(ip || '').trim().toLowerCase();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  if (s === '::1') s = '127.0.0.1';
  return s || 'local';
}

function makeOpenCodeSessionId() {
  return `oc_${randomBytes(12).toString('hex')}`;
}

function sanitizeOpenCodeSessionId(raw) {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 96);
  return cleaned || makeOpenCodeSessionId();
}

export function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return null;
  if (s.length <= 10) return '••••' + s.slice(-2);
  const prefix = s.startsWith('sk-or-')
    ? 'sk-or-'
    : s.startsWith('oc_sk_')
      ? 'oc_sk_'
      : s.startsWith('csk-')
        ? 'csk-'
        : s.startsWith('gsk_')
          ? 'gsk_'
          : s.slice(0, 4);
  return `${prefix}••••${s.slice(-4)}`;
}

function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || '');
    if (!ALLOWED_ROLES.has(role)) continue;
    const content = String(m.content || '').trim().slice(0, MAX_MESSAGE_CHARS);
    if (!content) continue;
    const entry = {
      id: typeof m.id === 'string' && m.id.length <= 64 ? m.id : randomBytes(6).toString('hex'),
      role,
      content,
      ts: Number.isFinite(Number(m.ts)) ? Number(m.ts) : Date.now(),
    };
    if (typeof m.model === 'string' && m.model.trim()) entry.model = cleanStr(m.model, 100);
    if (Array.isArray(m.actions) && m.actions.length) {
      entry.actions = m.actions
        .filter((a) => a && typeof a === 'object' && typeof a.label === 'string')
        .slice(0, 8)
        .map((a) => ({ label: cleanStr(a.label, 120), ok: a.ok !== false }));
    }
    out.push(entry);
  }
  return out.slice(-MAX_MESSAGES);
}

function sanitizeNotes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const n of raw) {
    const text = typeof n === 'string' ? n : (n && typeof n.text === 'string' ? n.text : '');
    const clean = text.trim().slice(0, MAX_NOTE_CHARS);
    if (!clean) continue;
    out.push({
      id: (n && typeof n === 'object' && typeof n.id === 'string' && n.id.length <= 64) ? n.id : randomBytes(5).toString('hex'),
      text: clean,
      ts: (n && Number.isFinite(Number(n.ts))) ? Number(n.ts) : Date.now(),
    });
  }
  return out.slice(-MAX_NOTES);
}

function normalizePayload(raw = {}) {
  const lang = ALLOWED_LANGUAGES.has(raw.language) ? raw.language : DEFAULT_LANGUAGE;
  const provider = ALLOWED_PROVIDERS.has(raw.provider) ? raw.provider : DEFAULT_PROVIDER;
  const opencodeEndpoint = normalizeOpenCodeEndpoint(raw.opencodeEndpoint);
  const opencodeSessionId = raw.opencodeSessionId ? sanitizeOpenCodeSessionId(raw.opencodeSessionId) : makeOpenCodeSessionId();
  let model = cleanStr(raw.model || '', 120);
  if (!model) {
    model = defaultModelFor(provider);
  } else if (provider === 'opencode' && !isFreeOpenCodeModel(model)) {
    model = DEFAULT_OPENCODE_MODEL;
  } else if (provider === 'opencode-api') {
    model = normalizeOpenCodeApiModel(model);
  } else if (provider !== 'opencode') {
    model = normalizeModelForProvider(provider, model);
  }
  return {
    provider,
    openrouterApiKey: cleanStr(raw.openrouterApiKey || '', 400),
    opencodeApiKey: cleanStr(raw.opencodeApiKey || '', 400),
    cerebrasApiKey: cleanStr(raw.cerebrasApiKey || '', 400),
    groqApiKey: cleanStr(raw.groqApiKey || '', 400),
    opencodeEndpoint,
    opencodeSessionId,
    model,
    traderName: cleanStr(raw.traderName || '', 48),
    language: lang,
    messages: sanitizeMessages(raw.messages),
    notes: sanitizeNotes(raw.notes),
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    updatedAt: Date.now(),
  };
}

/** Derives a 32-byte AES-256 key from a passcode and base64 salt using scrypt. */
export function deriveKey(passcode, saltB64) {
  if (typeof passcode !== 'string' || passcode.length < MIN_PASSCODE_LEN) {
    throw new Error(`Passcode must be at least ${MIN_PASSCODE_LEN} characters.`);
  }
  const salt = Buffer.from(String(saltB64 || ''), 'base64');
  if (salt.length < 16) throw new Error('Invalid vault salt.');
  return scryptSync(passcode, salt, 32, SCRYPT_PARAMS);
}

/** Encrypts a JSON-serializable payload into a self-contained AES-256-GCM envelope. */
export function encryptVaultEnvelope(key, saltB64, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: AI_VAULT_FORMAT,
    v: AI_VAULT_VERSION,
    alg: 'AES-256-GCM',
    kdf: 'scrypt',
    salt: saltB64,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
    updatedAt: new Date().toISOString(),
  };
}

/** Decrypts an AES-256-GCM vault envelope. Throws if passcode is wrong or ciphertext is tampered. */
export function decryptVaultEnvelope(key, envelope) {
  if (!isValidVaultEnvelope(envelope)) {
    throw new Error('Invalid encrypted AI vault file.');
  }
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ct = Buffer.from(envelope.ct, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

/** Structural validator for imported or on-disk encrypted AI vault files. */
export function isValidVaultEnvelope(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (raw.format !== AI_VAULT_FORMAT || raw.v !== AI_VAULT_VERSION) return false;
  if (raw.alg !== 'AES-256-GCM' || raw.kdf !== 'scrypt') return false;
  for (const field of ['salt', 'iv', 'tag', 'ct']) {
    if (typeof raw[field] !== 'string' || !raw[field].length) return false;
  }
  try {
    if (Buffer.from(raw.salt, 'base64').length < 16) return false;
    if (Buffer.from(raw.iv, 'base64').length !== 12) return false;
    if (Buffer.from(raw.tag, 'base64').length !== 16) return false;
    if (Buffer.from(raw.ct, 'base64').length < 2) return false;
  } catch {
    return false;
  }
  return true;
}

/** Constant-time passcode check helper via decrypting a buffer or canary. */
export function safeEqualHex(a, b) {
  try {
    const ba = Buffer.from(String(a || ''), 'hex');
    const bb = Buffer.from(String(b || ''), 'hex');
    return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export class AIVault {
  constructor({ dataDir = null, envApiKey = '' } = {}) {
    this.dataDir = dataDir || null;
    this.filePath = dataDir ? path.join(dataDir, 'ai-vault.enc') : null;
    this.sessionFilePath = dataDir ? path.join(dataDir, 'ai-vault.unlock.json') : null;
    this.sessionSecretPath = dataDir ? path.join(dataDir, 'ai-vault.session.key') : null;
    this.envApiKey = cleanStr(envApiKey || process.env.OPENROUTER_API_KEY || '', 400);
    this._key = null;
    this._salt = null;
    this._data = null;
    this._unlockedIp = null;
    this._memoryEnvelope = null; // Used when running with no dataDir (tests/ephemeral)
    this._memoryUnlockGrant = null;
    this._memorySessionSecret = null;
  }

  _ipHash(ip) {
    return createHash('sha256').update(`bf-vault-ip:${normalizeIp(ip)}`).digest('hex');
  }

  _getSessionSecret() {
    if (!this.sessionSecretPath) {
      if (!this._memorySessionSecret) this._memorySessionSecret = randomBytes(32);
      return this._memorySessionSecret;
    }
    try {
      if (existsSync(this.sessionSecretPath)) {
        const hex = readFileSync(this.sessionSecretPath, 'utf8').trim();
        const buf = Buffer.from(hex, 'hex');
        if (buf.length === 32) return buf;
      }
    } catch { /* regenerate below */ }
    const secret = randomBytes(32);
    mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.sessionSecretPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, secret.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.sessionSecretPath);
    return secret;
  }

  _wrapKeyForIp(rawKey, ip) {
    const secret = this._getSessionSecret();
    return createHmac('sha256', secret).update(`bf-vault-wrap:${normalizeIp(ip)}`).digest();
  }

  _readUnlockGrant() {
    if (!this.sessionFilePath) return this._memoryUnlockGrant;
    if (!existsSync(this.sessionFilePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.sessionFilePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      if (parsed.v !== 1 || typeof parsed.ipHash !== 'string' || typeof parsed.iv !== 'string' || typeof parsed.tag !== 'string' || typeof parsed.ct !== 'string') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  _persistUnlockGrant(ip) {
    if (!ip || !this._key || !this._salt) return;
    const norm = normalizeIp(ip);
    const wrapKey = this._wrapKeyForIp(this._key, norm);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', wrapKey, iv);
    const payload = Buffer.from(JSON.stringify({ keyB64: this._key.toString('base64'), salt: this._salt }), 'utf8');
    const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
    const tag = cipher.getAuthTag();
    const grant = {
      v: 1,
      ipHash: this._ipHash(norm),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ct: ct.toString('base64'),
      unlockedAt: Date.now(),
    };
    this._unlockedIp = norm;
    if (!this.sessionFilePath) {
      this._memoryUnlockGrant = grant;
      return;
    }
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.sessionFilePath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, JSON.stringify(grant, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.sessionFilePath);
    } catch { /* non-fatal on read-only disk */ }
  }

  _clearUnlockGrant() {
    this._unlockedIp = null;
    this._memoryUnlockGrant = null;
    if (this.sessionFilePath && existsSync(this.sessionFilePath)) {
      try { unlinkSync(this.sessionFilePath); } catch { /* ignore */ }
    }
  }

  ensureUnlockedForIp(ip) {
    if (!ip) return this.isUnlocked();
    const norm = normalizeIp(ip);
    if (this.isUnlocked()) {
      if (!this._unlockedIp) return true;
      return this._unlockedIp === norm;
    }
    const grant = this._readUnlockGrant();
    if (!grant) return false;
    if (grant.ipHash !== this._ipHash(norm)) return false;
    const env = this._readEnvelope();
    if (!env || !isValidVaultEnvelope(env)) {
      this._clearUnlockGrant();
      return false;
    }
    try {
      const wrapKey = this._wrapKeyForIp(null, norm);
      const decipher = createDecipheriv('aes-256-gcm', wrapKey, Buffer.from(grant.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(grant.tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(grant.ct, 'base64')), decipher.final()]).toString('utf8');
      const unwrapped = JSON.parse(plain);
      const key = Buffer.from(String(unwrapped?.keyB64 || ''), 'base64');
      if (key.length !== 32) {
        this._clearUnlockGrant();
        return false;
      }
      const raw = decryptVaultEnvelope(key, env);
      this._key = key;
      this._salt = env.salt;
      this._data = normalizePayload(raw);
      this._unlockedIp = norm;
      return true;
    } catch {
      this._clearUnlockGrant();
      return false;
    }
  }

  isUnlockedForIp(ip) {
    return this.ensureUnlockedForIp(ip);
  }

  hasIpChanged(ip) {
    if (!ip || !this.exists()) return false;
    const norm = normalizeIp(ip);
    if (this.isUnlocked() && this._unlockedIp && this._unlockedIp !== norm) return true;
    const grant = this._readUnlockGrant();
    return Boolean(grant && grant.ipHash && grant.ipHash !== this._ipHash(norm));
  }

  _readEnvelope() {
    if (!this.filePath) return this._memoryEnvelope;
    if (!existsSync(this.filePath)) return null;
    const text = readFileSync(this.filePath, 'utf8');
    return JSON.parse(text);
  }

  _writeEnvelope(envelope) {
    if (!this.filePath) {
      this._memoryEnvelope = envelope;
      return;
    }
    mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const serialized = JSON.stringify(envelope, null, 2);
    writeFileSync(tmp, serialized, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.filePath);
  }

  exists() {
    if (!this.filePath) return Boolean(this._memoryEnvelope);
    return existsSync(this.filePath);
  }

  isUnlocked() {
    return Boolean(this._key && this._data);
  }

  getStatus({ ip = null } = {}) {
    const unlocked = ip ? this.isUnlockedForIp(ip) : this.isUnlocked();
    const ipChanged = ip ? (!unlocked && this.hasIpChanged(ip)) : false;
    const ipBound = Boolean(this._unlockedIp || this._readUnlockGrant());
    const provider = unlocked ? (this._data?.provider || DEFAULT_PROVIDER) : DEFAULT_PROVIDER;
    const activeKey = unlocked && provider !== 'opencode'
      ? String(this._data?.[providerKeyFieldName(provider)] || '')
      : '';
    const hasVaultKey = unlocked && Boolean(activeKey);
    const envFallback = provider === 'openrouter' && Boolean(this.envApiKey);
    const model = unlocked
      ? (this._data?.model || defaultModelFor(provider))
      : DEFAULT_MODEL;
    return {
      exists: this.exists(),
      unlocked,
      ipChanged,
      ipBound,
      provider,
      keyless: provider === 'opencode',
      hasKey: hasVaultKey || envFallback,
      hasOpenRouterKey: unlocked && Boolean(this._data?.openrouterApiKey),
      hasOpenCodeKey: unlocked && Boolean(this._data?.opencodeApiKey),
      hasCerebrasKey: unlocked && Boolean(this._data?.cerebrasApiKey),
      hasGroqKey: unlocked && Boolean(this._data?.groqApiKey),
      opencodeEndpoint: unlocked ? normalizeOpenCodeEndpoint(this._data?.opencodeEndpoint) : DEFAULT_OPENCODE_API_ENDPOINT,
      keySource: provider === 'opencode' ? 'opencode' : (hasVaultKey ? 'vault' : (envFallback ? 'env' : 'none')),
      keyMask: hasVaultKey ? maskApiKey(activeKey) : (envFallback ? maskApiKey(this.envApiKey) : null),
      model,
      traderName: unlocked ? (this._data?.traderName || '') : '',
      language: unlocked ? (this._data?.language || DEFAULT_LANGUAGE) : DEFAULT_LANGUAGE,
      messageCount: unlocked ? (this._data?.messages?.length || 0) : 0,
      notesCount: unlocked ? (this._data?.notes?.length || 0) : 0,
      updatedAt: unlocked ? (this._data?.updatedAt || null) : null,
      fileName: 'ai-vault.enc',
      persistent: Boolean(this.filePath),
    };
  }

  getEffectiveCredentials() {
    const provider = this.isUnlocked() ? (this._data.provider || DEFAULT_PROVIDER) : DEFAULT_PROVIDER;
    if (this.isUnlocked() && provider === 'opencode') {
      return {
        provider: 'opencode',
        apiKey: '',
        model: normalizeOpenCodeModel(this._data.model),
        traderName: this._data.traderName || '',
        language: this._data.language || DEFAULT_LANGUAGE,
        source: 'opencode',
      };
    }
    if (this.isUnlocked() && provider === 'opencode-api') {
      return {
        provider: 'opencode-api',
        apiKey: this._data.opencodeApiKey || '',
        opencodeEndpoint: normalizeOpenCodeEndpoint(this._data.opencodeEndpoint),
        opencodeSessionId: this._data.opencodeSessionId || makeOpenCodeSessionId(),
        model: normalizeOpenCodeApiModel(this._data.model),
        traderName: this._data.traderName || '',
        language: this._data.language || DEFAULT_LANGUAGE,
        source: this._data.opencodeApiKey ? 'vault' : 'none',
      };
    }
    if (this.isUnlocked() && (provider === 'cerebras' || provider === 'groq')) {
      const slot = providerKeyFieldName(provider);
      const pKey = this._data[slot] || '';
      return {
        provider,
        apiKey: pKey,
        model: normalizeModelForProvider(provider, this._data.model),
        traderName: this._data.traderName || '',
        language: this._data.language || DEFAULT_LANGUAGE,
        source: pKey ? 'vault' : 'none',
      };
    }
    if (this.isUnlocked() && this._data.openrouterApiKey) {
      return {
        provider: 'openrouter',
        apiKey: this._data.openrouterApiKey,
        model: this._data.model || DEFAULT_MODEL,
        traderName: this._data.traderName || '',
        language: this._data.language || DEFAULT_LANGUAGE,
        source: 'vault',
      };
    }
    if (this.envApiKey) {
      return {
        provider: 'openrouter',
        apiKey: this.envApiKey,
        model: this.isUnlocked() && provider === 'openrouter' ? (this._data.model || DEFAULT_MODEL) : DEFAULT_MODEL,
        traderName: this._data?.traderName || '',
        language: this._data?.language || DEFAULT_LANGUAGE,
        source: 'env',
      };
    }
    return {
      provider: ALLOWED_PROVIDERS.has(provider) ? provider : 'openrouter',
      apiKey: '',
      model: provider === 'opencode'
        ? normalizeOpenCodeModel(this._data?.model)
        : provider === 'opencode-api'
          ? normalizeOpenCodeApiModel(this._data?.model)
          : DEFAULT_MODEL,
      traderName: this._data?.traderName || '',
      language: this._data?.language || DEFAULT_LANGUAGE,
      source: 'none',
    };
  }

  getMessages() {
    return this._data ? [...this._data.messages] : [];
  }

  getNotes() {
    return this._data ? [...this._data.notes] : [];
  }

  setup({ passcode, apiKey = '', model = DEFAULT_MODEL, provider = DEFAULT_PROVIDER, opencodeEndpoint = DEFAULT_OPENCODE_API_ENDPOINT, traderName = '', language = DEFAULT_LANGUAGE, overwrite = false, ip = null } = {}) {
    if (this.exists() && !overwrite && !(ip ? this.isUnlockedForIp(ip) : this.isUnlocked())) {
      const err = new Error('Encrypted AI vault already exists. Unlock it with your passcode first.');
      err.status = 409;
      throw err;
    }
    if (typeof passcode !== 'string' || passcode.length < MIN_PASSCODE_LEN) {
      const err = new Error(`Passcode must be at least ${MIN_PASSCODE_LEN} characters.`);
      err.status = 400;
      throw err;
    }
    const saltB64 = randomBytes(16).toString('base64');
    const key = deriveKey(passcode, saltB64);
    const normProvider = ALLOWED_PROVIDERS.has(provider) ? provider : DEFAULT_PROVIDER;
    const keySlot = normProvider !== 'opencode' ? providerKeyFieldName(normProvider) : null;
    const payload = normalizePayload({
      provider: normProvider,
      openrouterApiKey: '',
      opencodeApiKey: '',
      cerebrasApiKey: '',
      groqApiKey: '',
      ...(keySlot ? { [keySlot]: apiKey } : {}),
      opencodeEndpoint,
      opencodeSessionId: this._data?.opencodeSessionId || makeOpenCodeSessionId(),
      model: model || defaultModelFor(normProvider),
      traderName,
      language,
      messages: this._data?.messages || [],
      notes: this._data?.notes || [],
      createdAt: this._data?.createdAt || Date.now(),
    });
    const env = encryptVaultEnvelope(key, saltB64, payload);
    this._writeEnvelope(env);
    this._key = key;
    this._salt = saltB64;
    this._data = payload;
    if (ip) this._persistUnlockGrant(ip);
    return this.getStatus({ ip });
  }

  unlock(passcode, { ip = null } = {}) {
    const env = this._readEnvelope();
    if (!env) {
      const err = new Error('No encrypted AI vault file found yet. Create one first.');
      err.status = 404;
      throw err;
    }
    if (!isValidVaultEnvelope(env)) {
      const err = new Error('Encrypted AI vault file is corrupted.');
      err.status = 422;
      throw err;
    }
    let key;
    try {
      key = deriveKey(passcode, env.salt);
    } catch (e) {
      e.status = 400;
      throw e;
    }
    try {
      const raw = decryptVaultEnvelope(key, env);
      this._key = key;
      this._salt = env.salt;
      this._data = normalizePayload(raw);
    } catch {
      const err = new Error('Incorrect vault passcode.');
      err.status = 401;
      throw err;
    }
    if (ip) this._persistUnlockGrant(ip);
    return {
      status: this.getStatus({ ip }),
      messages: this.getMessages(),
      notes: this.getNotes(),
    };
  }

  _persist() {
    if (!this._key || !this._salt || !this._data) {
      const err = new Error('Unlock the encrypted AI vault first.');
      err.status = 423;
      throw err;
    }
    this._data.updatedAt = Date.now();
    const env = encryptVaultEnvelope(this._key, this._salt, this._data);
    this._writeEnvelope(env);
  }

  update(patch = {}) {
    if (!this.isUnlocked()) {
      const err = new Error('Unlock the encrypted AI vault first.');
      err.status = 423;
      throw err;
    }
    if (typeof patch.provider === 'string' && ALLOWED_PROVIDERS.has(patch.provider)) {
      this._data.provider = patch.provider;
    }
    const provider = this._data.provider || DEFAULT_PROVIDER;
    if (typeof patch.apiKey === 'string' && provider !== 'opencode') {
      const trimmed = patch.apiKey.trim();
      const slot = providerKeyFieldName(provider);
      if (trimmed === '__CLEAR__') this._data[slot] = '';
      else if (trimmed) this._data[slot] = cleanStr(trimmed, 400);
    }
    if (typeof patch.opencodeEndpoint === 'string') {
      this._data.opencodeEndpoint = normalizeOpenCodeEndpoint(patch.opencodeEndpoint);
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      const nextModel = cleanStr(patch.model.trim(), 120);
      if (provider === 'opencode') this._data.model = normalizeOpenCodeModel(nextModel);
      else if (provider === 'opencode-api') this._data.model = normalizeOpenCodeApiModel(nextModel);
      else this._data.model = normalizeModelForProvider(provider, nextModel);
    } else if (provider === 'opencode' && !isFreeOpenCodeModel(this._data.model)) {
      this._data.model = DEFAULT_OPENCODE_MODEL;
    } else if (provider === 'opencode-api') {
      this._data.model = normalizeOpenCodeApiModel(this._data.model);
    } else if (provider !== 'opencode') {
      this._data.model = normalizeModelForProvider(provider, this._data.model);
    }
    if (typeof patch.traderName === 'string') {
      this._data.traderName = cleanStr(patch.traderName, 48);
    }
    if (typeof patch.language === 'string' && ALLOWED_LANGUAGES.has(patch.language)) {
      this._data.language = patch.language;
    }
    if (typeof patch.newPasscode === 'string' && patch.newPasscode.length > 0) {
      if (patch.newPasscode.length < MIN_PASSCODE_LEN) {
        const err = new Error(`New passcode must be at least ${MIN_PASSCODE_LEN} characters.`);
        err.status = 400;
        throw err;
      }
      const nextSalt = randomBytes(16).toString('base64');
      this._key = deriveKey(patch.newPasscode, nextSalt);
      this._salt = nextSalt;
      if (this._unlockedIp) this._persistUnlockGrant(this._unlockedIp);
    }
    this._persist();
    return this.getStatus({ ip: this._unlockedIp });
  }

  appendMessages(entries = []) {
    if (!this.isUnlocked()) return false;
    const cleaned = sanitizeMessages([...this._data.messages, ...entries]);
    this._data.messages = cleaned;
    this._persist();
    return true;
  }

  clearMessages() {
    if (!this.isUnlocked()) {
      const err = new Error('Unlock the encrypted AI vault first.');
      err.status = 423;
      throw err;
    }
    this._data.messages = [];
    this._persist();
    return this.getStatus();
  }

  addNote(text) {
    if (!this.isUnlocked()) return null;
    const clean = cleanStr(text, MAX_NOTE_CHARS);
    if (!clean) return null;
    if (this._data.notes.some((n) => n.text.toLowerCase() === clean.toLowerCase())) {
      return this._data.notes.find((n) => n.text.toLowerCase() === clean.toLowerCase());
    }
    const note = { id: randomBytes(5).toString('hex'), text: clean, ts: Date.now() };
    this._data.notes = [...this._data.notes, note].slice(-MAX_NOTES);
    this._persist();
    return note;
  }

  removeNote(id) {
    if (!this.isUnlocked()) {
      const err = new Error('Unlock the encrypted AI vault first.');
      err.status = 423;
      throw err;
    }
    this._data.notes = this._data.notes.filter((n) => n.id !== id);
    this._persist();
    return this.getNotes();
  }

  lock() {
    if (this._key && typeof this._key.fill === 'function') {
      try { this._key.fill(0); } catch { /* ignore */ }
    }
    this._key = null;
    this._salt = null;
    this._data = null;
    this._clearUnlockGrant();
    return this.getStatus();
  }

  exportEnvelope() {
    const env = this._readEnvelope();
    if (!env) {
      const err = new Error('No encrypted AI vault file exists yet.');
      err.status = 404;
      throw err;
    }
    return env;
  }

  importEnvelope(raw, passcode, { ip = null } = {}) {
    if (!isValidVaultEnvelope(raw)) {
      const err = new Error('Invalid encrypted AI vault file.');
      err.status = 400;
      throw err;
    }
    const key = deriveKey(passcode, raw.salt);
    let parsed;
    try {
      parsed = decryptVaultEnvelope(key, raw);
    } catch {
      const err = new Error('Incorrect passcode for the imported vault file.');
      err.status = 401;
      throw err;
    }
    const normalized = normalizePayload(parsed);
    const reEncrypted = encryptVaultEnvelope(key, raw.salt, normalized);
    this._writeEnvelope(reEncrypted);
    this._key = key;
    this._salt = raw.salt;
    this._data = normalized;
    if (ip) this._persistUnlockGrant(ip);
    return {
      status: this.getStatus({ ip }),
      messages: this.getMessages(),
      notes: this.getNotes(),
    };
  }

  destroy() {
    this.lock();
    if (this.filePath && existsSync(this.filePath)) {
      unlinkSync(this.filePath);
    }
    this._memoryEnvelope = null;
  }
}

export function createAIVault(opts = {}) {
  return new AIVault(opts);
}
