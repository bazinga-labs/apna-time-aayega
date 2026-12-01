#!/usr/bin/env node
/**
 * One-command dev session for the Apna Time Aayega extension.
 *
 * Usage (from the repo root):  npm run dev
 *
 * - Starts the file watcher (dev/watch.mjs) that powers live reload.
 * - Opens Playwright's Chromium with the unpacked extension loaded, using a
 *   persistent profile in .dev-profile/ so your API key and settings survive restarts.
 * - Opens the dashboard with ?devReload, so edits to src/ reload it automatically
 *   (background/lib/manifest changes reload the whole extension).
 *
 * Why not your installed Chrome: Chrome 137+ ignores --load-extension in branded builds.
 * Playwright's Chromium honours it. Install it once with:  npm run setup
 *
 * If a `.test.env` file exists, its settings (API key, addresses, travel windows, preferences)
 * are written into the profile at launch. See `.test.env.example`.
 *
 * Env: DEV_HEADLESS=1  run without a window (smoke-checking only)
 *      DEV_SEED=0      do not load `.test.env`, keep the profile's saved settings
 *      DEV_PROFILE_DIR use another profile directory
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTestEnv } from './testEnv.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLAYWRIGHT_ENTRY = join(ROOT, 'e2e', 'node_modules', 'playwright', 'index.mjs');
const PROFILE_DIR = process.env.DEV_PROFILE_DIR || join(ROOT, '.dev-profile');

if (!existsSync(PLAYWRIGHT_ENTRY)) {
  console.error('Playwright is not installed yet. Run:  npm run setup');
  process.exit(1);
}

const { chromium } = await import(pathToFileURL(PLAYWRIGHT_ENTRY).href);

// Read `.test.env` before starting the browser so a typo fails fast.
let seedSettings = null;
if (process.env.DEV_SEED !== '0') {
  try {
    seedSettings = loadTestEnv();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

// Importing the watcher starts it (it listens on 127.0.0.1:8765 and exits on port clashes).
await import('./watch.mjs');

let context;
try {
  context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chromium',
    headless: process.env.DEV_HEADLESS === '1',
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: null,
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
    timeout: 60000,
  });
} catch (err) {
  console.error(`Could not start Chromium: ${err.message}`);
  console.error('If the browser is missing, run:  npm run setup');
  process.exit(1);
}

const worker =
  context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://')) ||
  (await context.waitForEvent('serviceworker', { timeout: 30000 }));
const extId = new URL(worker.url()).host;

if (seedSettings) {
  await worker.evaluate((settings) => chrome.storage.local.set({ commuteSettings: settings }), seedSettings);
  console.log('Loaded settings from .test.env (DEV_SEED=0 to skip).');
}
const dashboardUrl = `chrome-extension://${extId}/src/dashboard.html?devReload`;

const page = context.pages()[0] || (await context.newPage());
await page.goto(dashboardUrl);

console.log(`Extension ID: ${extId}`);
console.log(`Dashboard:    ${dashboardUrl}`);
console.log('Edit files under src/ and the dashboard reloads. Close the browser or press Ctrl+C to stop.');

context.on('close', () => process.exit(0));
process.on('SIGINT', async () => {
  await context.close().catch(() => {});
  process.exit(0);
});
