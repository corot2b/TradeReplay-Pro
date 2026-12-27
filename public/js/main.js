// Entry module: authenticates & hydrates user state from the SQLite backend before booting app.js.
import { createLoaderController } from './loader.js';
import { bootstrapBackend } from './backend-sync.js';
import { bootstrapWorkspaceStorage, requestWorkspaceSave } from './workspace-storage.js';

const loader = createLoaderController();

async function importAppWithRetry() {
  const delays = [600, 1400, 2600];
  let lastErr;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const spec = attempt === 0 ? './app.js' : `./app.js?r=${attempt}`;
      return await import(spec);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err || '');
      const retryable = /failed to fetch|dynamically imported module|networkerror|load failed|429/i.test(msg);
      if (!retryable || attempt >= delays.length) throw err;
      loader.setStage(0.78 + attempt * 0.04, `Reconnecting (${attempt + 1}/${delays.length})`);
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
  throw lastErr;
}

try {
  loader.setStage(0.22, 'Preparing workspace');
  await bootstrapWorkspaceStorage();

  loader.setStage(0.48, 'Checking session');
  await bootstrapBackend({
    onNeedAuth: () => loader.finish({ immediate: true }),
  });

  loader.setStage(0.78, 'Loading charts');
  await importAppWithRetry();

  requestWorkspaceSave();
  loader.finish();
} catch (err) {
  console.error('[boot]', err);
  loader.finish({ immediate: true });
}
