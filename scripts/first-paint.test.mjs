import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/js/first-paint.js', import.meta.url), 'utf8');
const originalViewport = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';

function boot(desktopView, storageUnavailable = false) {
  const viewport = { content: originalViewport };
  const document = {
    querySelector: (selector) => {
      assert.equal(selector, 'meta[name="viewport"]');
      return viewport;
    },
    documentElement: { dataset: {}, style: { setProperty() {} } },
  };
  runInNewContext(source, {
    window: { __TRADEREPLAY_DESKTOP_VIEW__: desktopView },
    document,
    localStorage: {
      getItem: () => {
        if (storageUnavailable) throw new Error('Storage unavailable');
        return '"light"';
      },
    },
  });
  return { viewport: viewport.content, theme: document.documentElement.dataset.theme };
}

test('Android fits the full desktop layout', () => {
  assert.equal(boot(true).viewport, 'width=1440, user-scalable=no, viewport-fit=cover');
  assert.equal(boot(true).theme, 'light');
});

test('browser and desktop Tauri keep the device viewport', () => {
  assert.equal(boot(undefined).viewport, originalViewport);
  assert.equal(boot(false).viewport, originalViewport);
});

test('Android viewport still applies when theme storage is unavailable', () => {
  assert.equal(boot(true, true).viewport, 'width=1440, user-scalable=no, viewport-fit=cover');
});
