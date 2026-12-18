// On-device encrypted per-profile storage manager.
// Every profile gets its own isolated folder:
//   OPFS: BackframeVault/profiles/<profileId>/vault.enc
//   IndexedDB fallback (older mobile browsers): object store 'files' keyed by 'profiles/<profileId>/vault.enc'
// Only non-secret profile metadata (display name, salt, encrypted canary) lives in profiles.json.
// The derived AES-256-GCM CryptoKey stays strictly in JS memory until the vault is locked.

import {
  VAULT_ITERATIONS, VAULT_VERSION,
  createKeyCheck, createSalt, decryptPayload, deriveVaultKey,
  encryptPayload, sanitizeProfileId, validateVaultExport, verifyKeyCheck,
} from './vault-crypto.js';
import { workspaceSnapshot, restoreWorkspace } from './workspace-snapshot.js';

const ROOT_DIR = 'BackframeVault';
const PROFILES_DIR = 'profiles';
const REGISTRY_FILE = 'profiles.json';
const IDB_NAME = 'backframe-vault';
const IDB_STORE = 'files';

let activeProfile = null; // { id, displayName, salt, check, key, folder, backend }
let registryCache = null;
let saveTimer = null;
let saving = false;
let pendingSave = false;
let fsDriver = null;

const listeners = new Set();
export const onVaultChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => { try { fn(getVaultStatus()); } catch {} });

function idbDriver() {
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return {
    name: 'Device IndexedDB (encrypted)',
    async readJson(key) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    },
    async writeJson(key, value) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async deleteKey(key) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
  };
}

async function getDriver() {
  if (fsDriver) return fsDriver;
  if (navigator.storage?.getDirectory) {
    try {
      const root = await navigator.storage.getDirectory();
      const appDir = await root.getDirectoryHandle(ROOT_DIR, { create: true });
      const profilesDir = await appDir.getDirectoryHandle(PROFILES_DIR, { create: true });
      const getFileIn = async (dir, name, create = false) => dir.getFileHandle(name, { create });
      const readFrom = async (dir, name) => {
        try {
          const fh = await getFileIn(dir, name, false);
          return JSON.parse(await (await fh.getFile()).text());
        } catch (e) {
          if (e.name === 'NotFoundError') return null;
          throw e;
        }
      };
      const writeTo = async (dir, name, value) => {
        const fh = await getFileIn(dir, name, true);
        const w = await fh.createWritable();
        try {
          await w.write(JSON.stringify(value));
          await w.close();
        } catch (e) {
          await w.abort().catch(() => {});
          throw e;
        }
      };
      fsDriver = {
        name: 'Device Folder Storage (OPFS · AES-256-GCM)',
        async readJson(key) {
          if (key === REGISTRY_FILE) return readFrom(appDir, REGISTRY_FILE);
          const m = /^profiles\/([a-z0-9_-]+)\/vault\.enc$/.exec(key);
          if (!m) return null;
          try {
            const pDir = await profilesDir.getDirectoryHandle(m[1], { create: false });
            return readFrom(pDir, 'vault.enc');
          } catch (e) {
            if (e.name === 'NotFoundError') return null;
            throw e;
          }
        },
        async writeJson(key, value) {
          if (key === REGISTRY_FILE) return writeTo(appDir, REGISTRY_FILE, value);
          const m = /^profiles\/([a-z0-9_-]+)\/vault\.enc$/.exec(key);
          if (!m) throw new Error('Invalid profile vault path.');
          const pDir = await profilesDir.getDirectoryHandle(m[1], { create: true });
          return writeTo(pDir, 'vault.enc', value);
        },
        async deleteKey(key) {
          const m = /^profiles\/([a-z0-9_-]+)\/vault\.enc$/.exec(key);
          if (!m) return;
          try {
            await profilesDir.removeEntry(m[1], { recursive: true });
          } catch {}
        },
      };
      navigator.storage?.persist?.().catch(() => {});
      return fsDriver;
    } catch {
      // Fall through to IndexedDB
    }
  }
  fsDriver = idbDriver();
  return fsDriver;
}

const vaultPathFor = (id) => `profiles/${id}/vault.enc`;

export function getVaultStatus() {
  return {
    unlocked: !!activeProfile,
    profileId: activeProfile?.id || null,
    displayName: activeProfile?.displayName || null,
    folder: activeProfile?.folder || null,
    backend: fsDriver?.name || 'On-device encrypted storage',
    lastSavedAt: activeProfile?.lastSavedAt || null,
  };
}

export async function listProfiles() {
  const drv = await getDriver();
  const data = await drv.readJson(REGISTRY_FILE);
  registryCache = Array.isArray(data?.profiles) ? data.profiles : [];
  return registryCache.map(({ id, displayName, createdAt, lastLoginAt }) => ({
    id, displayName, createdAt, lastLoginAt, folder: `${ROOT_DIR}/profiles/${id}/`,
  }));
}

async function saveRegistry(list) {
  const drv = await getDriver();
  registryCache = list;
  await drv.writeJson(REGISTRY_FILE, { v: VAULT_VERSION, profiles: list });
}

function uniqueId(displayName, existing) {
  const base = sanitizeProfileId(displayName);
  const taken = new Set(existing.map((p) => p.id));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export async function createProfile(displayName, password, { seedCurrentWorkspace = true } = {}) {
  const cleanName = String(displayName || '').trim().slice(0, 40);
  if (!cleanName) throw new Error('Enter a profile name.');
  const drv = await getDriver();
  await listProfiles();
  const id = uniqueId(cleanName, registryCache);
  const salt = createSalt();
  const key = await deriveVaultKey(password, salt, VAULT_ITERATIONS);
  const check = await createKeyCheck(key);
  const now = new Date().toISOString();
  const meta = { id, displayName: cleanName, salt, iterations: VAULT_ITERATIONS, check, createdAt: now, lastLoginAt: now };

  const snapshot = seedCurrentWorkspace ? workspaceSnapshot(localStorage) : { v: 1, savedAt: Date.now(), items: {} };
  const encrypted = await encryptPayload(key, snapshot);
  await drv.writeJson(vaultPathFor(id), encrypted);
  await saveRegistry([...registryCache, meta]);

  activeProfile = { ...meta, key, folder: `${ROOT_DIR}/profiles/${id}/`, lastSavedAt: now };
  emit();
  return getVaultStatus();
}

export async function unlockProfile(profileId, password) {
  const drv = await getDriver();
  await listProfiles();
  const meta = registryCache.find((p) => p.id === profileId);
  if (!meta) throw new Error('Profile not found.');
  const key = await deriveVaultKey(password, meta.salt, meta.iterations || VAULT_ITERATIONS);
  const ok = await verifyKeyCheck(key, meta.check);
  if (!ok) throw new Error('Incorrect password for this profile.');

  const enc = await drv.readJson(vaultPathFor(meta.id));
  if (enc) {
    const snapshot = await decryptPayload(key, enc);
    if (snapshot && typeof snapshot === 'object' && snapshot.items) {
      restoreWorkspace(localStorage, snapshot);
    }
  }
  meta.lastLoginAt = new Date().toISOString();
  await saveRegistry(registryCache);
  activeProfile = { ...meta, key, folder: `${ROOT_DIR}/profiles/${meta.id}/`, lastSavedAt: meta.lastLoginAt };
  emit();
  return getVaultStatus();
}

export async function saveActiveVaultNow() {
  if (!activeProfile || saving) {
    if (activeProfile) pendingSave = true;
    return false;
  }
  saving = true;
  pendingSave = false;
  try {
    const drv = await getDriver();
    const snapshot = workspaceSnapshot(localStorage);
    const enc = await encryptPayload(activeProfile.key, snapshot);
    await drv.writeJson(vaultPathFor(activeProfile.id), enc);
    activeProfile.lastSavedAt = new Date().toISOString();
    emit();
    return true;
  } finally {
    saving = false;
    if (pendingSave) scheduleVaultSave();
  }
}

export function scheduleVaultSave() {
  if (!activeProfile) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void saveActiveVaultNow(); }, 450);
}

export function lockVault() {
  clearTimeout(saveTimer);
  activeProfile = null;
  emit();
}

export async function deleteProfile(profileId, password) {
  const drv = await getDriver();
  await listProfiles();
  const meta = registryCache.find((p) => p.id === profileId);
  if (!meta) throw new Error('Profile not found.');
  const key = await deriveVaultKey(password, meta.salt, meta.iterations || VAULT_ITERATIONS);
  if (!(await verifyKeyCheck(key, meta.check))) throw new Error('Incorrect password.');
  await drv.deleteKey(vaultPathFor(profileId));
  await saveRegistry(registryCache.filter((p) => p.id !== profileId));
  if (activeProfile?.id === profileId) lockVault();
  else emit();
}

export async function exportEncryptedVault(profileId) {
  const drv = await getDriver();
  await listProfiles();
  const id = profileId || activeProfile?.id;
  const meta = registryCache.find((p) => p.id === id);
  if (!meta) throw new Error('No profile selected.');
  if (activeProfile?.id === id) await saveActiveVaultNow();
  const data = await drv.readJson(vaultPathFor(id));
  if (!data) throw new Error('Vault folder is empty.');
  return {
    format: 'backframe-encrypted-vault',
    v: VAULT_VERSION,
    displayName: meta.displayName,
    salt: meta.salt,
    iterations: meta.iterations || VAULT_ITERATIONS,
    check: meta.check,
    exportedAt: new Date().toISOString(),
    data,
  };
}

export async function importEncryptedVault(raw, password) {
  if (!validateVaultExport(raw)) throw new Error('Not a valid Backframe encrypted vault file.');
  const key = await deriveVaultKey(password, raw.salt, raw.iterations || VAULT_ITERATIONS);
  if (!(await verifyKeyCheck(key, raw.check))) throw new Error('Incorrect password for this backup file.');
  const snapshot = await decryptPayload(key, raw.data);
  const drv = await getDriver();
  await listProfiles();
  const id = uniqueId(raw.displayName, registryCache);
  const now = new Date().toISOString();
  const meta = {
    id, displayName: raw.displayName.slice(0, 40),
    salt: raw.salt, iterations: raw.iterations || VAULT_ITERATIONS,
    check: raw.check, createdAt: now, lastLoginAt: now,
  };
  await drv.writeJson(vaultPathFor(id), raw.data);
  await saveRegistry([...registryCache, meta]);
  if (snapshot && typeof snapshot === 'object' && snapshot.items) {
    restoreWorkspace(localStorage, snapshot);
  }
  activeProfile = { ...meta, key, folder: `${ROOT_DIR}/profiles/${id}/`, lastSavedAt: now };
  emit();
  return getVaultStatus();
}

export function initVaultAutosave() {
  window.addEventListener('tradereplay:storage-change', () => scheduleVaultSave());
  window.addEventListener('storage', () => scheduleVaultSave());
  document.addEventListener('visibilitychange', () => { if (document.hidden && activeProfile) void saveActiveVaultNow(); });
  window.addEventListener('pagehide', () => { if (activeProfile) void saveActiveVaultNow(); });
}
