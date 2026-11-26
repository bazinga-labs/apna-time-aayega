/**
 * Dev-only live reload for extension pages.
 *
 * Inert unless the page is opened with ?devReload. When enabled it polls the
 * local watcher (`node dev/watch.mjs`) and:
 *  - reloads the page when only UI files change;
 *  - asks the background worker to reload the whole extension when background,
 *    shared lib, or manifest files change. The worker reopens the dashboard after.
 */

const DEV_SERVER_VERSION_URL = 'http://127.0.0.1:8765/version';
const DEV_POLL_INTERVAL_MS = 1000;
export const DEV_QUERY_FLAG = 'devReload';
export const DEV_REOPEN_KEY = 'devReopenDashboard';
export const DEV_RELOAD_MESSAGE = 'DEV_RELOAD';

// Changes here need the service worker and shared modules reloaded, not just one page.
const EXTENSION_LEVEL_PATH = /^(manifest\.json|src\/background\.js|src\/lib\/)/;

/** Returns the sorted paths whose fingerprint was added, removed, or changed. */
export function diffFiles(prev = {}, next = {}) {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  return [...keys].filter((k) => prev[k] !== next[k]).sort();
}

export function needsExtensionReload(changedPaths = []) {
  return changedPaths.some((p) => EXTENSION_LEVEL_PATH.test(p));
}

export function isDevReloadRequested(search = '') {
  return new URLSearchParams(search).has(DEV_QUERY_FLAG);
}

/**
 * Starts polling when the page was opened with ?devReload.
 * Returns the interval id, or null when dev reload was not requested.
 */
export function startDevReload({ search = globalThis.location?.search ?? '' } = {}) {
  if (!isDevReloadRequested(search)) return null;

  let baseline = null;
  let watcherMissing = false;

  const timer = setInterval(async () => {
    let data;
    try {
      const res = await fetch(DEV_SERVER_VERSION_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
      watcherMissing = false;
    } catch {
      if (!watcherMissing) {
        console.info('[devReload] watcher not reachable. Start it with: node dev/watch.mjs');
        watcherMissing = true;
      }
      return;
    }

    if (baseline === null) {
      baseline = data.files;
      return;
    }

    const changed = diffFiles(baseline, data.files);
    if (changed.length === 0) return;

    clearInterval(timer);
    console.info('[devReload] changed:', changed.join(', '));
    if (needsExtensionReload(changed)) {
      chrome.runtime.sendMessage({ type: DEV_RELOAD_MESSAGE }).catch(() => {});
    } else {
      location.reload();
    }
  }, DEV_POLL_INTERVAL_MS);

  return timer;
}
