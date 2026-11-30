/**
 * Dev-only live reload for extension pages.
 *
 * Inert unless the page is opened with ?devReload. When enabled it polls the
 * local watcher (`node dev/watch.mjs`) and also lets `./run_tests.sh --browser` hand over
 * settings from .test.env (see seedFromWatcher). It polls and:
 *  - reloads the page when only UI files change;
 *  - asks the background worker to reload the whole extension when background,
 *    shared lib, or manifest files change. The worker reopens the dashboard after.
 */

const DEV_SERVER_VERSION_URL = 'http://127.0.0.1:8765/version';
const DEV_POLL_INTERVAL_MS = 1000;
export const DEV_QUERY_FLAG = 'devReload';
export const DEV_REOPEN_KEY = 'devReopenDashboard';
export const DEV_RELOAD_MESSAGE = 'DEV_RELOAD';
export const DEV_SEED_PARAM = 'devSeed';
const DEV_SEED_URL = 'http://127.0.0.1:8765/seed';
const SEED_TOKEN_RE = /^[A-Za-z0-9_-]{16,}$/;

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

/** Returns the one-time seed token from `#devSeed=...`, or null. Needs ?devReload as well. */
export function getSeedToken({ search = '', hash = '' } = {}) {
  if (!isDevReloadRequested(search)) return null;
  const token = new URLSearchParams(String(hash).replace(/^#/, '')).get(DEV_SEED_PARAM);
  return token && SEED_TOKEN_RE.test(token) ? token : null;
}

/**
 * Dev only: when the page URL carries `#devSeed=<token>`, fetches the settings the watcher
 * loaded from .test.env (the token works once, and no secret is put in the URL) and saves them.
 * Returns true when settings were saved, so the caller can reload the page without the hash.
 */
export async function seedFromWatcher({
  search = globalThis.location?.search ?? '',
  hash = globalThis.location?.hash ?? '',
  fetchImpl = fetch,
  storage = globalThis.chrome?.storage?.local,
} = {}) {
  const token = getSeedToken({ search, hash });
  if (!token) return false;
  try {
    const res = await fetchImpl(`${DEV_SEED_URL}?token=${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await storage.set({ commuteSettings: await res.json() });
    return true;
  } catch (err) {
    console.info(`[devReload] could not load .test.env settings: ${err.message}`);
    return false;
  }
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
