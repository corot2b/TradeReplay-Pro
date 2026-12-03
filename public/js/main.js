// Entry module: authenticates & hydrates user state from the SQLite backend before booting app.js.
import { bootstrapBackend } from './backend-sync.js';

await bootstrapBackend();
await import('./app.js');
