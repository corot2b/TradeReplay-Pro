// Keeps browser/Android Back button inside the app instead of closing the website on a single tap.
// Tracks open UI depth against history entries, closes topmost layers step-by-step on popstate,
// returns Chart -> Dashboard, and asks for a second Back press to exit from the root screen.

/**
 * @param {{
 *   steps: Array<{ id: string, isOpen: () => boolean, close: () => void }>,
 *   onExitPrompt?: () => void,
 *   enabled?: boolean,
 * }} opts
 */
export function createBackNavigation({ steps, onExitPrompt, enabled = true }) {
  if (!enabled || typeof history?.pushState !== 'function') {
    return {
      arm: () => {},
      sync: () => {},
      scheduleSync: () => {},
      notifyUrl: () => {},
      shouldIgnoreHashChange: () => false,
    };
  }

  let activeUrl = location.href;
  let pushedDepth = -1;
  let skipPops = 0;
  let ignoreHashUntil = 0;
  let exitArmed = false;
  let exitTimer = null;
  let syncTimer = null;

  const activeCount = () => {
    let n = 0;
    for (const s of steps) if (s.isOpen()) n += 1;
    return n;
  };

  const disarmExit = () => {
    exitArmed = false;
    clearTimeout(exitTimer);
    exitTimer = null;
  };

  const replaceUrl = (state, url = activeUrl) => {
    try { history.replaceState(state, '', url); } catch {}
  };

  // Normalize reload state to a clean root marker so stale depth is never inherited.
  replaceUrl({ trNav: 'root', depth: -1 }, activeUrl);

  const armGuard = () => {
    disarmExit();
    if (pushedDepth < 0) {
      pushedDepth = 0;
      try { history.pushState({ trNav: 'guard', depth: 0 }, '', activeUrl); } catch {}
    }
  };

  const alignHistoryTo = (target) => {
    if (target > pushedDepth) {
      while (pushedDepth < target) {
        pushedDepth += 1;
        const role = pushedDepth === 0 ? 'guard' : 'layer';
        try { history.pushState({ trNav: role, depth: pushedDepth }, '', activeUrl); } catch {}
      }
      return;
    }
    if (target < pushedDepth) {
      const delta = target - pushedDepth;
      pushedDepth = target;
      skipPops += 1;
      history.go(delta);
    }
  };

  const sync = () => {
    clearTimeout(syncTimer);
    syncTimer = null;
    const open = activeCount();
    if (exitArmed && open === 0) return;
    if (open > 0) disarmExit();
    alignHistoryTo(Math.max(0, open));
  };

  const scheduleSync = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 25);
  };

  document.addEventListener('pointerdown', armGuard, true);
  document.addEventListener('pointerup', scheduleSync, true);
  document.addEventListener('click', scheduleSync, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' || e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
    armGuard();
    scheduleSync();
  }, true);

  window.addEventListener('popstate', (e) => {
    const st = e.state;
    // Restore active workspace hash if popping an older entry carried a stale symbol/tf hash.
    if (location.href !== activeUrl && (st?.trNav || skipPops > 0)) {
      ignoreHashUntil = performance.now() + 250;
      replaceUrl(st, activeUrl);
    }
    if (skipPops > 0) {
      skipPops -= 1;
      return;
    }

    clearTimeout(syncTimer);
    syncTimer = null;
    const rawDepth = typeof st?.depth === 'number' ? st.depth : -1;
    pushedDepth = Math.max(-1, rawDepth);

    const step = steps.find((s) => s.isOpen());
    if (step) {
      disarmExit();
      try { step.close(); } catch {}
      const remaining = activeCount();
      if (remaining < pushedDepth) alignHistoryTo(remaining);
      return;
    }

    pushedDepth = -1;
    if (!exitArmed) {
      exitArmed = true;
      onExitPrompt?.();
      exitTimer = setTimeout(() => { exitArmed = false; }, 2400);
    }
  });

  return {
    arm: armGuard,
    sync,
    scheduleSync,
    notifyUrl(url) {
      activeUrl = url.startsWith('http') ? url : new URL(url, location.origin).href;
    },
    shouldIgnoreHashChange: () => performance.now() < ignoreHashUntil,
  };
}
