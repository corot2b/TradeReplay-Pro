import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceSnapshot, restoreWorkspace } from '../public/js/workspace-snapshot.js';
const storage = (entries) => {
  const map = new Map(Object.entries(entries));
  return { get length() { return map.size; }, key: (i) => [...map.keys()][i], getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) };
};
test('workspace survives cache loss without copying authentication credentials', () => {
  const before = storage({ 'tradereplay.sessions': '[{"id":"gold"}]', 'tradereplay.authToken': 'secret', 'other-app': 'x' });
  const snapshot = workspaceSnapshot(before, 100);
  assert.deepEqual(snapshot.entries, { 'tradereplay.sessions': '[{"id":"gold"}]' });
  const after = storage({});
  assert.equal(restoreWorkspace(after, snapshot), true);
  assert.equal(after.getItem('tradereplay.sessions'), '[{"id":"gold"}]');
});
test('older file never overwrites a newer unsaved workspace', () => {
  const cache = storage({ 'tradereplay.workspaceRevision': '200', 'tradereplay.sessions': 'new' });
  assert.equal(restoreWorkspace(cache, { version: 1, updatedAt: 100, entries: { 'tradereplay.sessions': 'old' } }), false);
  assert.equal(cache.getItem('tradereplay.sessions'), 'new');
});
test('invalid snapshot does not partly modify saved state', () => {
  const cache = storage({ 'tradereplay.sessions': 'original' });
  assert.throws(() => restoreWorkspace(cache, { version: 1, updatedAt: 100, entries: { 'tradereplay.sessions': 'replacement', outside: 'bad' } }));
  assert.equal(cache.getItem('tradereplay.sessions'), 'original');
});
