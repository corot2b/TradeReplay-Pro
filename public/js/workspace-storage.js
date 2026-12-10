import { runFlushHooks } from './util.js';
import { workspaceSnapshot, restoreWorkspace, workspaceKey } from './workspace-snapshot.js';

let backend;
let timer;
let pending = false;
let writing = false;
let status = { location: 'On this device', state: 'starting', error: '' };
export const workspaceStorageStatus = () => ({ ...status });

function report(state, error = '') {
  status = { ...status, state, error };
  window.dispatchEvent(new CustomEvent('tradereplay:storage-status', { detail: status }));
}

async function fileBackend() {
  const invoke = window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke;
  if (invoke) {
    status.location = 'App storage / storage/workspace.json';
    return { read: () => invoke('load_workspace'), write: (snapshot) => invoke('save_workspace', { snapshot }) };
  }
  if (navigator.storage?.getDirectory) {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('TradeReplayPro', { create: true });
    const dir = await app.getDirectoryHandle('storage', { create: true });
    status.location = 'Browser storage / TradeReplayPro/storage/workspace.json';
    const readFile = async (name) => {
      try { return JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text()); }
      catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
    };
    const writeFile = async (name, value) => {
      const file = await dir.getFileHandle(name, { create: true });
      const stream = await file.createWritable();
      try { await stream.write(JSON.stringify(value)); await stream.close(); }
      catch (e) { await stream.abort().catch(() => {}); throw e; }
    };
    return {
      read: async () => {
        try { return await readFile('workspace.json') || await readFile('workspace.previous.json'); }
        catch { return await readFile('workspace.previous.json'); }
      },
      write: async (snapshot) => {
        const previous = await readFile('workspace.json').catch(() => null);
        if (previous) await writeFile('workspace.previous.json', previous);
        await writeFile('workspace.json', snapshot);
      },
    };
  }
  // Older WebViews keep their existing persistent cache; native builds use the file backend.
  status.location = 'Browser storage';
  return { read: async () => null, write: async () => {} };
}

export function requestWorkspaceSave() {
  pending = true;
  localStorage.setItem('tradereplay.workspaceRevision', String(Date.now()));
  clearTimeout(timer);
  timer = setTimeout(flushWorkspace, 350);
}

export async function flushWorkspace() {
  clearTimeout(timer);
  if (!backend || writing || !pending) return;
  writing = true;
  pending = false;
  report('saving');
  try {
    await backend.write(workspaceSnapshot(localStorage));
    report('saved');
  } catch (e) {
    pending = true;
    report('error', e?.message || String(e));
  } finally {
    writing = false;
    if (pending && status.state !== 'error') timer = setTimeout(flushWorkspace, 350);
  }
}

export async function bootstrapWorkspaceStorage() {
  try {
    backend = await fileBackend();
    const snapshot = await backend.read();
    if (snapshot) restoreWorkspace(localStorage, snapshot);
    navigator.storage?.persist?.().catch(() => {});
    report('saved');
  } catch (e) {
    report('error', e?.message || String(e));
  }
  window.addEventListener('tradereplay:storage-change', (e) => { if (workspaceKey(e.detail?.key)) requestWorkspaceSave(); });
  window.addEventListener('storage', (e) => { if (workspaceKey(e.key)) requestWorkspaceSave(); });
  const flush = () => { runFlushHooks(); requestWorkspaceSave(); void flushWorkspace(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);
  if (status.state !== 'error') requestWorkspaceSave();
}
