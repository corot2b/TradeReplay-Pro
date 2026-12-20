// Pure Web Crypto helpers for the on-device encrypted per-profile vault.
// Uses AES-256-GCM with keys derived via PBKDF2-SHA256 (120,000 iterations),
// a random 16-byte salt per profile, and a fresh random 12-byte IV per write.
// Works identically in browsers (Web Crypto API) and Node.js 22+ tests.

const subtle = () => globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const VAULT_VERSION = 1;
export const VAULT_ITERATIONS = 120000;
export const VAULT_CHECK_TEXT = 'backframe-vault-verified-v1';

/** Converts a Uint8Array to base64 without stack overflow on large snapshots. */
export function bytesToB64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Converts a base64 string back into a Uint8Array. */
export function b64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Turns a display name into a strict, path-safe folder identifier ([a-z0-9_-]{1,32}).
 * Prevents path traversal or collision with special folder names.
 */
export function sanitizeProfileId(name) {
  const base = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 24);
  return base || 'profile';
}

/** Generates a random 16-byte salt encoded as base64. */
export function createSalt() {
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  return bytesToB64(salt);
}

/** Derives a non-exportable AES-256-GCM CryptoKey from a password and base64 salt. */
export async function deriveVaultKey(password, saltB64, iterations = VAULT_ITERATIONS, extractable = false) {
  if (typeof password !== 'string' || password.length < 4) {
    throw new Error('Password must be at least 4 characters.');
  }
  const baseKey = await subtle().importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle().deriveKey(
    {
      name: 'PBKDF2',
      salt: b64ToBytes(saltB64),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    extractable,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypts any JSON-serializable payload with a fresh random 12-byte IV. */
export async function encryptPayload(key, data) {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plain = encoder.encode(JSON.stringify(data));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, plain);
  return {
    v: VAULT_VERSION,
    alg: 'AES-256-GCM',
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(ct)),
  };
}

/** Decrypts an AES-256-GCM envelope. Throws if the password is wrong or data is tampered. */
export async function decryptPayload(key, envelope) {
  if (!envelope || envelope.alg !== 'AES-256-GCM' || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') {
    throw new Error('Invalid encrypted vault payload.');
  }
  const plain = await subtle().decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(envelope.iv) },
    key,
    b64ToBytes(envelope.ct),
  );
  return JSON.parse(decoder.decode(plain));
}

/** Creates an encrypted verification canary so we never store plaintext passwords. */
export function createKeyCheck(key) {
  return encryptPayload(key, { check: VAULT_CHECK_TEXT });
}

/** Returns true only when `key` decrypts the profile's verification canary. */
export async function verifyKeyCheck(key, checkEnvelope) {
  try {
    const out = await decryptPayload(key, checkEnvelope);
    return out?.check === VAULT_CHECK_TEXT;
  } catch {
    return false;
  }
}

/** Validates an imported encrypted `.bfvault` file structure. */
export function validateVaultExport(raw) {
  if (!raw || typeof raw !== 'object') return false;
  if (raw.format !== 'backframe-encrypted-vault' || raw.v !== VAULT_VERSION) return false;
  if (typeof raw.displayName !== 'string' || !raw.displayName.trim()) return false;
  if (typeof raw.salt !== 'string' || !raw.salt) return false;
  if (!raw.check || typeof raw.check !== 'object') return false;
  if (!raw.data || typeof raw.data !== 'object') return false;
  if (raw.data.alg !== 'AES-256-GCM' || typeof raw.data.iv !== 'string' || typeof raw.data.ct !== 'string') return false;
  return true;
}
