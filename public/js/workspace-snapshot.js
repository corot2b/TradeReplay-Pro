const excluded = new Set(['tradereplay.authToken', 'tradereplay.authBase', 'tradereplay.workspaceRevision']);
export const workspaceKey = (key) => typeof key === 'string' && key.startsWith('tradereplay.') && !excluded.has(key) && !key.startsWith('tradereplay.unsynced_');

export function workspaceSnapshot(storage, updatedAt = Date.now()) {
  const entries = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (workspaceKey(key)) entries[key] = storage.getItem(key);
  }
  return { version: 1, updatedAt, entries };
}

export function restoreWorkspace(storage, snapshot) {
  if (!snapshot || snapshot.version !== 1 || !Number.isFinite(snapshot.updatedAt) || !snapshot.entries || typeof snapshot.entries !== 'object' || Array.isArray(snapshot.entries)) throw new Error('Invalid workspace backup');
  for (const [key, value] of Object.entries(snapshot.entries)) {
    if (!workspaceKey(key) || typeof value !== 'string') throw new Error('Invalid workspace entry');
  }
  const revision = Number(storage.getItem('tradereplay.workspaceRevision')) || 0;
  if (revision > snapshot.updatedAt) return false;
  // Validate everything before replacing any cached values.
  const oldKeys = [];
  for (let i = 0; i < storage.length; i++) if (workspaceKey(storage.key(i))) oldKeys.push(storage.key(i));
  for (const [key, value] of Object.entries(snapshot.entries)) storage.setItem(key, value);
  for (const key of oldKeys) if (!(key in snapshot.entries)) storage.removeItem(key);
  storage.setItem('tradereplay.workspaceRevision', String(snapshot.updatedAt));
  return true;
}
