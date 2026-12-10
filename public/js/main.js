// Entry module: authenticates & hydrates user state from the SQLite backend before booting app.js.
import { bootstrapBackend } from './backend-sync.js';
import { bootstrapWorkspaceStorage, requestWorkspaceSave } from './workspace-storage.js';

await bootstrapWorkspaceStorage();
await bootstrapBackend();
await import('./app.js');
requestWorkspaceSave();
