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

// Web Storage has no transaction API. Only undo completed writes, in reverse
// order, so a failed quota check never requires writing the failing key again.
export function applyStorageChanges(storage, changes) {
  const undo = [];
  try {
    for (const [key, value] of changes) {
      const previous = storage.getItem(key);
      if (previous === value) continue;
      if (value == null) storage.removeItem(key);
      else storage.setItem(key, value);
      undo.push([key, previous]);
    }
  } catch (error) {
    const failures = [error];
    for (const [key, previous] of undo.reverse()) {
      try {
        if (previous == null) storage.removeItem(key);
        else storage.setItem(key, previous);
      } catch (rollbackError) { failures.push(rollbackError); }
    }
    if (failures.length > 1) throw new AggregateError(failures, 'Workspace rollback failed. Keep the backup.');
    throw error;
  }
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
  applyStorageChanges(storage, [
    ...oldKeys.filter(key => !Object.hasOwn(snapshot.entries, key)).map(key => [key, null]),
    ...Object.entries(snapshot.entries),
    ['tradereplay.workspaceRevision', String(snapshot.updatedAt)],
  ]);
  return true;
}
