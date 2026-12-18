// Initial boot loading screen controller for Backframe.
// Driven by real startup milestones in main.js, with automatic failsafe exit,
// reduced-motion support, and instant skip via ?autostart=1.

export const DEFAULT_MIN_DISPLAY_MS = 950;
export const EXIT_DURATION_MS = 380;
export const FAILSAFE_TIMEOUT_MS = 6500;

/** Clamp progress cleanly to [0, 1]. */
export function clampProgress(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Skip poised hold duration when ?autostart=1 is set or reduced motion is preferred. */
export function shouldSkipLoader({ search = '', reducedMotion = false } = {}) {
  try {
    const params = new URLSearchParams(search);
    if (params.get('autostart') === '1') return true;
  } catch {}
  return Boolean(reducedMotion);
}

/** Compute remaining milliseconds before dismissing the loader so fast boots don't flicker. */
export function computeLoaderDelay({ elapsedMs = 0, minDisplayMs = DEFAULT_MIN_DISPLAY_MS, skip = false } = {}) {
  if (skip) return 0;
  const elapsed = Math.max(0, Number(elapsedMs) || 0);
  const minMs = Math.max(0, Number(minDisplayMs) || 0);
  return Math.max(0, Math.round(minMs - elapsed));
}

/**
 * Create a DOM controller bound to `#app-loader`.
 * Safely no-ops if the element is absent or already removed.
 */
export function createLoaderController({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  minDisplayMs = DEFAULT_MIN_DISPLAY_MS,
  exitDurationMs = EXIT_DURATION_MS,
  failsafeMs = FAILSAFE_TIMEOUT_MS,
  now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()),
} = {}) {
  const el = doc?.getElementById?.('app-loader') || null;
  const fillEl = el?.querySelector?.('.bf-loader-fill') || null;
  const statusEl = el?.querySelector?.('.bf-loader-status') || null;
  const startedAt = now();
  const reducedMotion = Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const skip = shouldSkipLoader({ search: win?.location?.search || '', reducedMotion });

  let progress = 0.12;
  let finishing = false;
  let done = false;
  let holdTimer = null;
  let removeTimer = null;
  let failsafeTimer = null;

  const setRootState = (state) => {
    try {
      if (doc?.documentElement) doc.documentElement.dataset.state = state;
    } catch {}
  };

  if (el) setRootState('loading');
  else setRootState('ready');

  const clearTimers = () => {
    if (holdTimer != null) { clearTimeout(holdTimer); holdTimer = null; }
    if (removeTimer != null) { clearTimeout(removeTimer); removeTimer = null; }
    if (failsafeTimer != null) { clearTimeout(failsafeTimer); failsafeTimer = null; }
  };

  const removeNow = () => {
    if (done) return;
    done = true;
    clearTimers();
    if (el) {
      el.hidden = true;
      el.setAttribute('aria-hidden', 'true');
      el.remove?.();
    }
    setRootState('ready');
  };

  const setStage = (nextProgress, label) => {
    if (!el || done) return;
    const clamped = Math.max(progress, clampProgress(nextProgress));
    progress = clamped;
    fillEl?.style?.setProperty?.('--ld-progress', String(clamped));
    if (typeof label === 'string' && label && statusEl) {
      statusEl.textContent = label;
    }
  };

  const beginExit = () => {
    if (!el || done) return;
    el.classList.add('is-leaving');
    el.setAttribute('aria-hidden', 'true');
    setRootState('ready');
    const exitWait = skip ? 0 : Math.max(0, exitDurationMs);
    if (exitWait === 0) {
      removeNow();
      return;
    }
    removeTimer = setTimeout(removeNow, exitWait);
  };

  const finish = ({ immediate = false } = {}) => {
    if (!el) {
      setRootState('ready');
      return;
    }
    if (done || finishing) return;
    finishing = true;
    if (failsafeTimer != null) { clearTimeout(failsafeTimer); failsafeTimer = null; }
    setStage(1, 'Ready');
    const waitMs = immediate ? 0 : computeLoaderDelay({ elapsedMs: now() - startedAt, minDisplayMs, skip });
    if (waitMs === 0) {
      if (immediate && skip) removeNow();
      else beginExit();
      return;
    }
    holdTimer = setTimeout(beginExit, waitMs);
  };

  if (el && failsafeMs > 0) {
    failsafeTimer = setTimeout(() => finish({ immediate: true }), failsafeMs);
  }

  return {
    setStage,
    finish,
    get progress() { return progress; },
    get isDone() { return done; },
  };
}
