// Entry module: authenticates & hydrates user state from the SQLite backend before booting app.js.
import { createLoaderController } from './loader.js';
import { bootstrapBackend } from './backend-sync.js';
import { bootstrapWorkspaceStorage, requestWorkspaceSave } from './workspace-storage.js';

const loader = createLoaderController();

try {
  loader.setStage(0.22, 'Preparing workspace');
  await bootstrapWorkspaceStorage();

  loader.setStage(0.48, 'Checking session');
  await bootstrapBackend();

  loader.setStage(0.78, 'Loading charts');
  await import('./app.js');

  requestWorkspaceSave();
  loader.finish();
} catch (err) {
  console.error('[boot]', err);
  loader.finish({ immediate: true });
}
