#!/usr/bin/env node
/**
 * Opens the extension dashboard in your real Chrome (not Playwright's Chromium).
 *
 * Usage:  ./run_tests.sh --browser           open the dashboard
 *         ./run_tests.sh --browser --setup   first: open chrome://extensions to load the extension
 *
 * Why not the OS default browser: macOS cannot open chrome-extension:// URLs through its
 * default-browser setting (a picker such as Choosy only handles http/https). So this opens
 * a named app with `open -a`.
 *
 * Needs the extension loaded once in that Chrome ("Load unpacked", pick this folder; branded
 * Chrome 137+ cannot be told to load it from the command line, so --setup guides this). The
 * extension ID of an unpacked extension is derived from its folder path, so it is computed
 * here. After pulling code that changed src/, click Reload on chrome://extensions once.
 *
 * Also starts the live-reload watcher, and hands over the settings from .test.env through a
 * one-time token (see seedFromWatcher in src/lib/devReload.js): nothing secret is put in the URL.
 *
 * Env: BROWSER_APP  app to open (default "Google Chrome")
 *      EXTENSION_ID use this ID instead of computing it from the folder path
 *      DEV_SEED=0   do not load .test.env
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { createHash, randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, loadTestEnv } from './testEnv.mjs';

/** Chrome's ID for an unpacked extension: first 16 bytes of SHA-256(path), hex digits mapped to a-p. */
export function unpackedExtensionId(path) {
  const hex = createHash('sha256').update(path).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');
}

/** Opens chrome://extensions, puts this folder's path on the clipboard, and waits for the user. */
async function guideLoadUnpacked(app) {
  spawnSync('pbcopy', { input: ROOT });
  spawnSync('open', ['-a', app, 'chrome://extensions'], { stdio: 'inherit' });
  console.log('One-time setup in the browser that just opened (chrome://extensions):');
  console.log('  1. Turn on "Developer mode" (top right).');
  console.log('  2. Click "Load unpacked".');
  console.log('  3. In the file dialog press Cmd+Shift+G, paste (the folder path is on your clipboard), press Enter, then "Select".');
  console.log(`     Folder: ${ROOT}`);
  console.log('  4. Check the extension card: its ID should match the one printed below. If not, re-run with EXTENSION_ID=<id shown>.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await rl.question('Press Enter when the extension is loaded... ');
  rl.close();
}

async function main() {
  const app = process.env.BROWSER_APP || 'Google Chrome';
  const extId = process.env.EXTENSION_ID || unpackedExtensionId(realpathSync(ROOT));

  if (process.argv.includes('--setup')) await guideLoadUnpacked(app);

  let settings = null;
  if (process.env.DEV_SEED !== '0') {
    try {
      settings = loadTestEnv();
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  }

  let hash = '';
  if (settings) {
    const token = randomBytes(18).toString('base64url');
    process.env.DEV_SEED_TOKEN = token; // read by watch.mjs, which serves the settings once
    hash = `#devSeed=${token}`;
  }

  // Importing the watcher starts it (127.0.0.1:8765) and exits on a port clash.
  await import('./watch.mjs');

  const url = `chrome-extension://${extId}/src/dashboard.html?devReload${hash}`;
  const result = spawnSync('open', ['-a', app, url], { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`Could not open "${app}". Set BROWSER_APP to another Chromium browser, e.g. BROWSER_APP="Brave Browser".`);
    process.exit(1);
  }

  console.log(`Opened ${app} on the dashboard (extension ID ${extId}).`);
  console.log(settings ? 'Settings from .test.env will be loaded once.' : 'No .test.env settings loaded.');
  console.log('If the page says ERR_BLOCKED_BY_CLIENT, the extension is not loaded in that Chrome. Run: ./run_tests.sh --browser --setup');
  console.log('Edit files under src/ and the dashboard reloads. Press Ctrl+C to stop the watcher.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
