#!/usr/bin/env node
/**
 * Opens an incognito window in Playwright's Chromium with the unpacked extension loaded
 * and enabled for incognito, then shows the dashboard there.
 *
 * Normally run through ./run_tests.sh --incognito (which installs the prerequisites first).
 *
 * How it works:
 *  0. Copies the extension to a temp folder and sets "incognito": "split" in the COPY only.
 *     Chromium refuses to load pages of "spanning" extensions (the manifest default) in an
 *     incognito tab (ERR_BLOCKED_BY_CLIENT). Your real manifest.json is not touched.
 *     Consequence: this is a snapshot taken at launch (no live reload), and incognito has
 *     its own empty storage, as split mode does.
 *  1. Starts Chromium directly (not through Playwright's launcher, which cannot open real
 *     incognito windows) with a throwaway profile, the extension copy, and a debugging port.
 *  2. Over DevTools, turns on Developer mode and "Allow in Incognito" for the extension.
 *     Chrome requires both and offers no command-line flag for either. Developer mode must be
 *     on first, or the extension is disabled when it reloads for the incognito change.
 *  3. Starts Chromium a second time with --incognito, which hands the URL to the running
 *     instance and opens an incognito window on the dashboard.
 *  4. Verifies the page really loaded in incognito, then waits until you close the window or
 *     press Ctrl+C.
 *
 * If a `.test.env` file exists, its settings are saved into the incognito window's own storage
 * (incognito storage starts empty) and the page is reloaded. DEV_SEED=0 skips this.
 *
 * Env: CHECK_BROWSER_PORT   debugging port (default 9333)
 *      CHECK_BROWSER_PAGE   extension page to open (default src/dashboard.html)
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTestEnv } from './testEnv.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLAYWRIGHT_ENTRY = join(ROOT, 'e2e', 'node_modules', 'playwright', 'index.mjs');
const PORT = Number(process.env.CHECK_BROWSER_PORT) || 9333;
const PAGE = process.env.CHECK_BROWSER_PAGE || 'src/dashboard.html';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(PLAYWRIGHT_ENTRY)) {
  console.error('Playwright is not installed. Run ./run_tests.sh --incognito, which installs it.');
  process.exit(1);
}
const { chromium } = await import(pathToFileURL(PLAYWRIGHT_ENTRY).href);

const exe = chromium.executablePath();
if (!existsSync(exe)) {
  console.error(`Chromium not found at ${exe}. Run ./run_tests.sh --incognito, which installs it.`);
  process.exit(1);
}

// Read `.test.env` before starting anything so a typo fails fast.
let seedSettings = null;
if (process.env.DEV_SEED !== '0') {
  try {
    seedSettings = loadTestEnv();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

const profile = mkdtempSync(join(tmpdir(), 'cwp-incognito-'));

// Step 0: a split-mode copy of the extension (see header). The original is never modified.
const EXT = mkdtempSync(join(tmpdir(), 'cwp-incognito-ext-'));
for (const name of ['manifest.json', 'src', 'icons']) cpSync(join(ROOT, name), join(EXT, name), { recursive: true });
const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
manifest.incognito = 'split';
writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(manifest, null, 2));

const baseArgs = [
  `--user-data-dir=${profile}`,
  `--remote-debugging-port=${PORT}`,
  '--no-first-run',
  '--no-default-browser-check',
];
const cdp = `http://127.0.0.1:${PORT}`;

let main;
let cleaning = false;
async function cleanup(code = 0) {
  if (cleaning) return;
  cleaning = true;
  main?.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
  rmSync(EXT, { recursive: true, force: true });
  process.exit(code);
}
process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));

try {
  // 1. Normal-profile instance with the extension loaded.
  main = spawn(
    exe,
    [...baseArgs, `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, 'about:blank'],
    { stdio: 'ignore' }
  );
  main.on('exit', (code, signal) => {
    console.log(`Chromium exited (${signal || `code ${code}`}).`);
    cleanup(0);
  });

  let browser;
  for (let i = 0; i < 40 && !browser; i++) {
    await sleep(250);
    browser = await chromium.connectOverCDP(cdp).catch(() => null);
  }
  if (!browser) throw new Error(`Chromium did not expose a debugging port on ${PORT}. Is another instance using it?`);

  const normal = browser.contexts()[0];
  // Chromium also runs built-in component extensions, so match ours by its worker script.
  const isOurs = (w) => w.url().startsWith('chrome-extension://') && w.url().endsWith('/src/background.js');
  const worker =
    normal.serviceWorkers().find(isOurs) ||
    (await normal.waitForEvent('serviceworker', { predicate: isOurs, timeout: 30000 }));
  const extId = new URL(worker.url()).host;

  // 2. Allow the extension in incognito (what the toggle on chrome://extensions does).
  const setup = (await normal.pages())[0] || (await normal.newPage());
  await setup.goto('chrome://extensions');
  // Developer mode must be on first. Changing incognito access reloads the extension, and
  // without Developer mode Chromium disables the reloaded unpacked extension
  // ("unsupportedDeveloperExtension"), which shows up as ERR_BLOCKED_BY_CLIENT.
  await setup.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  const access = await setup.evaluate(async (id) => {
    await chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, incognitoAccess: true });
    return (await chrome.developerPrivate.getExtensionInfo(id)).incognitoAccess;
  }, extId);
  if (!access?.isEnabled) throw new Error('Could not enable "Allow in Incognito" for the extension.');

  // Changing incognito access makes Chromium reload the extension. Opening the incognito
  // window before that finishes gives ERR_BLOCKED_BY_CLIENT, so wait until it is back up.
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    await sleep(250);
    ready = await setup
      .evaluate(async (id) => {
        const info = await chrome.developerPrivate.getExtensionInfo(id);
        return info.state === 'ENABLED' && info.incognitoAccess.isActive;
      }, extId)
      .catch(() => false);
  }
  if (!ready) throw new Error('The extension did not come back after enabling incognito access.');
  await sleep(1000); // let the reloaded service worker settle

  // 3. Open the incognito window on the extension page.
  const url = `chrome-extension://${extId}/${PAGE}`;
  spawn(exe, [...baseArgs, '--incognito', url], { stdio: 'ignore' });

  // 4. Verify the page actually loaded, in an incognito context. A blocked page keeps its URL,
  //    so check what it can do: only a loaded extension page has chrome.extension.
  const pagesNow = () => browser.contexts().flatMap((c) => c.pages());
  const probe = (p) =>
    p
      .evaluate(() => ({ title: document.title, incognito: chrome.extension.inIncognitoContext }))
      .catch(() => null);
  let incognitoPage;
  for (let attempt = 0; attempt < 40 && !incognitoPage; attempt++) {
    await sleep(500);
    for (const p of pagesNow()) {
      if (!p.url().includes(extId) && !p.url().startsWith('chrome-error://')) continue;
      const state = await probe(p);
      if (state?.incognito) {
        incognitoPage = p;
        break;
      }
      // Blocked or still loading: retry the navigation in that tab.
      if (p.url().startsWith('chrome-error://') || state === null) await p.goto(url).catch(() => {});
    }
  }
  if (!incognitoPage) {
    throw new Error('The extension page did not load in the incognito window (ERR_BLOCKED_BY_CLIENT?).');
  }
  console.log(`Verified: "${(await probe(incognitoPage)).title}" loaded in incognito.`);

  // Incognito has its own empty storage, so write .test.env settings from inside this page.
  if (seedSettings) {
    await incognitoPage.evaluate((settings) => chrome.storage.local.set({ commuteSettings: settings }), seedSettings);
    await incognitoPage.reload();
    console.log('Loaded settings from .test.env into the incognito window (DEV_SEED=0 to skip).');
  }

  // Close the helper tabs so only the incognito window remains. Match by URL because
  // Playwright can group the incognito page into the same context object.
  for (const p of pagesNow()) {
    if (p.url() === 'about:blank' || p.url().startsWith('chrome://')) await p.close().catch(() => {});
  }
  const session = await browser.newBrowserCDPSession();

  console.log('Incognito window is open with the extension loaded.');
  console.log(`  Extension ID: ${extId}`);
  console.log(`  Page:         ${url}`);
  console.log('Close the window or press Ctrl+C to stop.');

  // Exit once the last page is closed (macOS keeps the app alive after its windows close).
  let empty = 0;
  for (;;) {
    await sleep(1000);
    try {
      const { targetInfos: now } = await session.send('Target.getTargets');
      empty = now.some((t) => t.type === 'page') ? 0 : empty + 1;
    } catch {
      console.log('Lost the connection to Chromium.');
      break;
    }
    if (empty >= 2) {
      console.log('All windows closed.');
      break;
    }
  }
  await cleanup(0);
} catch (err) {
  console.error(`run_tests failed: ${err.message}`);
  await cleanup(1);
}
