#!/usr/bin/env node
/**
 * Loads the unpacked extension in headless Chromium and saves screenshots of its pages.
 *
 * Usage (from the repo root):  npm run screenshot
 * Output: screenshots/dashboard.png, dashboard-expanded.png, popup.png (git-ignored)
 *
 * Uses a throwaway profile, so it never touches your dev profile or settings.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'screenshots');
const PLAYWRIGHT_ENTRY = join(ROOT, 'e2e', 'node_modules', 'playwright', 'index.mjs');

if (!existsSync(PLAYWRIGHT_ENTRY)) {
  console.error('Playwright is not installed yet. Run:  npm run setup');
  process.exit(1);
}
const { chromium } = await import(pathToFileURL(PLAYWRIGHT_ENTRY).href);

mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'cwp-shot-'));
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
  timeout: 60000,
});

try {
  const worker =
    context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://')) ||
    (await context.waitForEvent('serviceworker', { timeout: 30000 }));
  const base = `chrome-extension://${new URL(worker.url()).host}`;
  const errors = [];

  async function open(path, size) {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${path}: ${m.text()}`));
    await page.setViewportSize(size);
    await page.goto(`${base}/${path}`);
    await page.waitForLoadState('networkidle');
    return page;
  }

  const dash = await open('src/dashboard.html', { width: 1200, height: 800 });
  await dash.screenshot({ path: join(OUT, 'dashboard.png') });
  await dash.click('#toggleAllBtn');
  await dash.screenshot({ path: join(OUT, 'dashboard-expanded.png'), fullPage: true });

  const popup = await open('src/popup.html', { width: 400, height: 600 });
  await popup.screenshot({ path: join(OUT, 'popup.png') });

  console.log(`Saved screenshots to ${OUT}`);
  if (errors.length) {
    console.error(`Page errors:\n  ${errors.join('\n  ')}`);
    process.exitCode = 1;
  }
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
