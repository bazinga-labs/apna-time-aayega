/**
 * End-to-end tests: loads the real unpacked extension into Chromium via Playwright.
 *
 * Google APIs are not called. Chrome maps routes.googleapis.com to a local HTTPS mock
 * (--host-resolver-rules), so the service worker's own fetches are answered too.
 *
 * Run from the e2e/ folder:  npm install && npx playwright install chromium && npm test
 * Env overrides:
 *   E2E_CHROME_PATH  use an installed Chrome instead of Playwright's Chromium
 *   E2E_HEADLESS=1   run without a window
 *   E2E_NO_SANDBOX=1 needed when running as root in a container
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';

const here = dirname(fileURLToPath(import.meta.url));
const EXTENSION_DIR = resolve(here, '..');
const MOCK_PORT = 8443;

// Settings used by every test. Windows come from the extension's defaults.
const BASE_SETTINGS = {
  googleMapsApiKey: 'test-key',
  manualEvents: [{ id: 'standup', summary: 'Standup', startHHMM: '09:00', endHHMM: '09:30' }],
  savedAddresses: [
    { id: 'addr-home', label: 'Home', address: '1 Main St, Pleasanton, CA', placeId: '', latLng: null, source: 'default' },
    { id: 'addr-work', label: 'Office', address: '2 Market St, San Francisco, CA', placeId: '', latLng: null, source: 'default' },
  ],
  activeWindowId: 'win-morning',
  notificationsEnabled: false,
};

// fixedDurationSeconds, when set, answers every route request with that drive time.
const mock = { routeRequests: [], placesRequests: [], fixedDurationSeconds: null };

const PLACE_SUGGESTIONS = [
  { placeId: 'ChIJmock1', main: '1 Main St', secondary: 'Pleasanton, CA, USA' },
  { placeId: 'ChIJmock2', main: '1 Main Plaza', secondary: 'Pleasanton, CA, USA' },
];

function startRoutesMock(certDir) {
  const server = https.createServer(
    {
      key: readFileSync(join(certDir, 'key.pem')),
      cert: readFileSync(join(certDir, 'cert.pem')),
    },
    (req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        if (req.url === '/v1/places:autocomplete') {
          const body = JSON.parse(raw || '{}');
          mock.placesRequests.push(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              suggestions: PLACE_SUGGESTIONS.map((s) => ({
                placePrediction: {
                  placeId: s.placeId,
                  text: { text: `${s.main}, ${s.secondary}` },
                  structuredFormat: { mainText: { text: s.main }, secondaryText: { text: s.secondary } },
                },
              })),
            })
          );
          return;
        }
        if (req.url !== '/directions/v2:computeRoutes') {
          res.writeHead(404).end();
          return;
        }
        const body = JSON.parse(raw || '{}');
        mock.routeRequests.push(body);
        // Duration grows 20 s per minute after 08:30, so 08:30 is the fastest slot.
        let duration = 1500;
        if (mock.fixedDurationSeconds) {
          duration = mock.fixedDurationSeconds;
        } else if (body.departureTime) {
          const d = new Date(body.departureTime);
          const minutesFrom0830 = d.getHours() * 60 + d.getMinutes() - (8 * 60 + 30);
          duration = 1200 + Math.max(0, minutesFrom0830) * 20;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            routes: [{ duration: `${duration}s`, staticDuration: '1000s', distanceMeters: 20000, description: 'I-680 S' }],
          })
        );
      });
    }
  );
  return new Promise((ok) => server.listen(MOCK_PORT, '127.0.0.1', () => ok(server)));
}

function makeCertificate() {
  const dir = mkdtempSync(join(tmpdir(), 'cwp-cert-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
    '-days', '1', '-subj', '/CN=routes.googleapis.com',
    '-addext', 'subjectAltName=DNS:routes.googleapis.com,DNS:places.googleapis.com,DNS:www.googleapis.com',
  ], { stdio: 'ignore' });
  return dir;
}

describe('Apna Time Aayega in Chromium', { concurrency: false }, () => {
  let context;
  let mockServer;
  let extId;
  let extBase;

  before(async () => {
    mockServer = await startRoutesMock(makeCertificate());
    const extArgs = [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      `--host-resolver-rules=MAP routes.googleapis.com 127.0.0.1:${MOCK_PORT},MAP places.googleapis.com 127.0.0.1:${MOCK_PORT},MAP www.googleapis.com 127.0.0.1:${MOCK_PORT}`,
      '--ignore-certificate-errors',
      '--no-proxy-server',
    ];
    if (process.env.E2E_NO_SANDBOX === '1') extArgs.push('--no-sandbox');

    context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'cwp-profile-')), {
      executablePath: process.env.E2E_CHROME_PATH || undefined,
      // The default headless shell cannot load extensions; the "chromium" channel uses
      // the full build in new headless mode, which can.
      channel: process.env.E2E_CHROME_PATH ? undefined : 'chromium',
      headless: process.env.E2E_HEADLESS === '1',
      ignoreDefaultArgs: ['--disable-extensions'],
      args: extArgs,
      timeout: 60000,
    });
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 30000 }));
    extId = new URL(sw.url()).host;
    extBase = `chrome-extension://${extId}`;
  });

  after(async () => {
    await context?.close();
    mockServer?.close();
  });

  /** Returns the extension service worker, waking it through an extension page if Chrome stopped it. */
  async function worker() {
    const alive = context.serviceWorkers().find((w) => w.url().includes(extId));
    if (alive) return alive;
    const page = await context.newPage();
    await page.goto(`${extBase}/src/popup.html`);
    const [woken] = await Promise.all([
      context.waitForEvent('serviceworker', { predicate: (w) => w.url().includes(extId), timeout: 30000 }),
      page.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_NEXT_ALARM' })),
    ]);
    await page.close();
    return woken;
  }

  async function seed(overrides = {}) {
    const sw = await worker();
    const settings = { ...BASE_SETTINGS, ...overrides };
    await sw.evaluate(async (s) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set({ commuteSettings: s });
    }, settings);
  }

  async function storedSettings() {
    const sw = await worker();
    return sw.evaluate(async () => (await chrome.storage.local.get('commuteSettings')).commuteSettings);
  }

  async function storedAnalysis() {
    const sw = await worker();
    return sw.evaluate(async () => (await chrome.storage.local.get('latestAnalysis')).latestAnalysis);
  }

  async function waitFor(check, what, timeoutMs = 30000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.fail(`timed out waiting for ${what}`);
  }

  async function openPage(path) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.goto(`${extBase}/${path}`);
    return { page, errors };
  }

  /** Expands every settings section with the toolbar button, as a user would. */
  async function expandAll(page) {
    if ((await page.textContent('#toggleAllBtn')).trim() === 'Expand all') {
      await page.click('#toggleAllBtn');
    }
  }

  async function runAnalysisFromDashboard() {
    const { page, errors } = await openPage('src/dashboard.html');
    await page.waitForSelector('#analyzeNowBtn');
    await page.selectOption('#targetDateMode', 'tomorrow');
    await page.click('#analyzeNowBtn');
    await waitFor(async () => Boolean((await storedAnalysis())?.bestSlot), 'a stored best slot')
      .catch((err) => errors.push(err.message));
    return { page, errors };
  }

  test('background schedules one alarm per enabled travel window', async () => {
    await seed();
    const sw = await worker();
    const names = await sw.evaluate(async () => (await chrome.alarms.getAll()).map((a) => a.name));
    assert.ok(names.includes('commute-window:win-morning'), `alarms: ${names}`);
    assert.ok(names.includes('commute-window:win-evening'), `alarms: ${names}`);
  });

  test('dashboard loads with no script errors and fills the form from storage', async () => {
    await seed();
    const { page, errors } = await openPage('src/dashboard.html');
    await page.waitForSelector('#googleMapsApiKey', { state: 'attached', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    assert.deepEqual(errors, [], `script errors on dashboard load: ${errors.join(' | ')}`);
    await page.waitForFunction(() => document.getElementById('googleMapsApiKey').value === 'test-key', null, { timeout: 10000 });
    await page.close();
  });

  test('analysis from the dashboard picks the fastest clear slot and stores it', async () => {
    await seed();
    mock.routeRequests.length = 0;
    const { page, errors } = await runAnalysisFromDashboard();
    const analysis = await storedAnalysis();
    const toast = await page.textContent('#toastBanner').catch(() => '');
    assert.ok(analysis?.bestSlot, `expected a stored best slot. toast: "${toast.trim()}" errors: ${errors.join(' | ')}`);
    assert.equal(analysis.bestSlot.slotKey, '08:30');
    assert.equal(analysis.bestSlot.hasConflict, false);
    // 7 departure slots from 08:30 to 10:00, plus the immediate "now" check.
    assert.ok(mock.routeRequests.length >= 8, `route calls: ${mock.routeRequests.length}`);

    const slot = (key) => analysis.slots.find((s) => s.slotKey === key);
    assert.equal(slot('08:45').hasConflict, true, 'a 08:45 departure overlaps the 09:00 standup');
    assert.equal(slot('09:00').hasConflict, true);
    assert.equal(slot('08:30').hasConflict, false);

    await page.waitForFunction(() => /8:30\s*AM/.test(document.getElementById('toastBanner').textContent));
    assert.deepEqual(errors, [], `script errors during analysis: ${errors.join(' | ')}`);
    await page.close();
  });

  test('settings sections start collapsed, in order, and expand or collapse together', async () => {
    await seed();
    const { page, errors } = await openPage('src/dashboard.html');
    await page.waitForSelector('.collapsible');
    const titles = await page.locator('.collapsible .card-title').allTextContents();
    assert.deepEqual(titles, ['Travel Windows', 'Address Book', 'Preferences', 'API & Connections', 'Share this plugin']);
    assert.equal(await page.locator('.collapsible.is-open').count(), 0);
    assert.equal(await page.textContent('#toggleAllBtn'), 'Expand all');

    await page.click('#toggleAllBtn');
    assert.equal(await page.locator('.collapsible.is-open').count(), 5);
    assert.equal(await page.textContent('#toggleAllBtn'), 'Collapse all');

    await page.click('.collapsible:has(.card-title:text-is("Preferences")) .card-toggle');
    assert.equal(await page.locator('.collapsible.is-open').count(), 4);
    assert.equal(await page.textContent('#toggleAllBtn'), 'Expand all');
    assert.deepEqual(errors, []);
    await page.close();
  });

  test('the dashboard header shows the extension icon (icons/icon128.png)', async () => {
    await seed();
    const { page, errors } = await openPage('src/dashboard.html');
    const logo = page.locator('.topbar-brand img.logo-mark');
    await logo.waitFor();
    assert.match(await logo.getAttribute('src'), /icons\/icon128\.png$/);
    const loaded = await logo.evaluate((img) => img.complete && img.naturalWidth > 0);
    assert.equal(loaded, true, 'the logo image failed to load');
    assert.deepEqual(errors, [], `script errors: ${errors.join(' | ')}`);
    await page.close();
  });

  test('the dashboard has no Overview tab or Google Calendar connection', async () => {
    await seed();
    const { page, errors } = await openPage('src/dashboard.html');
    await page.waitForSelector('.collapsible');
    assert.equal(await page.locator('.tab-btn, #tab-overview, #quickConnectCalBtn, #connectCalendarBtn').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  test('the new name shows in the dashboard and popup, and the API section explains the demo key', async () => {
    await seed();
    const dash = await openPage('src/dashboard.html');
    await dash.page.waitForSelector('.collapsible');
    assert.equal((await dash.page.textContent('header h1, .topbar h1, h1')).trim(), 'Apna Time Aayega');
    await expandAll(dash.page);
    const help = dash.page.locator('#sec-api');
    assert.match(await help.textContent(), /How do I get Google Maps API Key\?/);
    assert.equal(await help.locator('a[href="https://developers.google.com/maps/demo-key"]').count(), 1);
    assert.equal(await help.locator('a[href="https://developers.google.com/maps/get-started"]').count(), 1);
    const limits = await help.locator('.help-list li').allTextContents();
    assert.equal(limits.length, 5);
    assert.match(limits.join(' '), /personal Google accounts/);
    assert.match(limits.join(' '), /not for production/);
    assert.deepEqual(dash.errors, [], `dashboard script errors: ${dash.errors.join(' | ')}`);
    await dash.page.close();

    const popup = await openPage('src/popup.html');
    await popup.page.waitForSelector('h1');
    assert.equal((await popup.page.textContent('h1')).trim(), 'Apna Time Aayega');
    await popup.page.close();
  });

  test('popup checks one travel window and shows its result on that row', async () => {
    await seed();
    const { page, errors } = await openPage('src/popup.html');
    await page.waitForSelector('#windowList li');
    await page.click('button[data-window-id="win-morning"]');
    await page.waitForFunction(
      () => /Best time to leave: \d/.test(document.querySelector('li .window-result')?.textContent || ''),
      null,
      { timeout: 60000 }
    );
    const rowText = await page.textContent('li:has(button[data-window-id="win-morning"])');
    assert.match(rowText, /Commute time Now: \d+ min/);
    assert.match(rowText, /Best time to leave: \d{1,2}:\d{2}\s[AP]M/);
    const dots = page.locator('li:has(button[data-window-id="win-morning"]) .slot-dot');
    assert.ok((await dots.count()) >= 2, 'leave times are listed beside the check');
    assert.match(
      await page.locator('li:has(button[data-window-id="win-morning"]) .slot-line').first().getAttribute('title'),
      /^Leave /
    );
    assert.deepEqual(errors, [], `script errors in popup: ${errors.join(' | ')}`);
    await page.close();
  });

  /** "HH:MM" two hours after the next quarter hour, or null when that is tomorrow. */
  function arrivalTwoHoursOut() {
    const d = new Date();
    d.setSeconds(0, 0);
    d.setMinutes(Math.floor(d.getMinutes() / 15) * 15 + 15 + 120);
    if (d.getDate() !== new Date().getDate()) return null;
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  async function reachPrefs() {
    const sw = await worker();
    return sw.evaluate(async () => (await chrome.storage.local.get('reachPrefs')).reachPrefs);
  }

  test('reach-by: suggestions every 15 minutes, Check finds a leave time, and the time is remembered', async (t) => {
    const arriveBy = arrivalTwoHoursOut();
    if (!arriveBy) return t.skip('too late in the day for an arrival two hours out');
    await seed();
    mock.fixedDurationSeconds = 1500;
    try {
      const { page, errors } = await openPage('src/popup.html');
      await page.waitForSelector('#reachCheckBtn:not([disabled])');
      assert.equal(await page.inputValue('#reachDest'), 'work');
      assert.equal(await page.inputValue('#reachDay'), 'today');
      assert.deepEqual(await page.locator('#reachDay option').allTextContents(), ['today', 'tomorrow']);
      const sources = () => page.locator('#reachSource option').allTextContents();
      assert.deepEqual(await sources(), ['Current Location', 'Home']);

      await page.click('#reachTime');
      const items = page.locator('#reachTimeList .autocomplete-item');
      await items.first().waitFor();
      const first = await items.evaluateAll((els) => els.slice(0, 3).map((el) => el.dataset.hhmm));
      const mins = first.map((hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));
      assert.deepEqual([mins[1] - mins[0], mins[2] - mins[1]], [15, 15], `suggestions: ${first}`);
      assert.equal(mins[0] % 15, 0);

      // The open list must not be clipped by the popup.
      const lastVisible = items.nth(2);
      const box = await lastVisible.boundingBox();
      const topHhmm = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest('.autocomplete-item')?.dataset.hhmm ?? null,
        [box.x + box.width / 2, box.y + box.height / 2]
      );
      assert.equal(topHhmm, first[2]);

      const [h, m] = arriveBy.split(':').map(Number);
      await page.fill('#reachTime', String(h % 12 || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' am' : ' pm'));
      await page.locator(`#reachTimeList .autocomplete-item[data-hhmm="${arriveBy}"]`).click();
      mock.routeRequests.length = 0;
      await page.click('#reachCheckBtn');
      await page.waitForFunction(() => /Best time to leave: \d/.test(document.getElementById('reachBest').textContent), null, {
        timeout: 30000,
      });
      // 25 min drive: the quarter hour 30 min before arrival is the latest that is on time.
      assert.match(await page.textContent('#reachBest'), /Best time to leave: \d{1,2}:\d{2}\s[AP]M/);
      assert.ok((await page.locator('#reachBody .slot-dot').count()) >= 2, 'the reach slate lists leave times');
      assert.ok(mock.routeRequests.length >= 2, `route calls: ${mock.routeRequests.length}`);
      assert.deepEqual(mock.routeRequests[0].origin, { address: BASE_SETTINGS.savedAddresses[0].address });
      assert.deepEqual(mock.routeRequests[0].destination, { address: BASE_SETTINGS.savedAddresses[1].address });
      assert.deepEqual((await reachPrefs()).recentTimes, [arriveBy]);
      await page.close();

      const again = await openPage('src/popup.html');
      await again.page.waitForSelector('#reachCheckBtn:not([disabled])');
      assert.match(await again.page.textContent('#reachBest'), /Best time to leave: \d/, 'the last result shows again');
      assert.match(await again.page.inputValue('#reachTime'), /^\d{1,2}:\d{2}\s[AP]M$/, 'the last time is filled in');
      await again.page.fill('#reachTime', '');
      const recent = again.page.locator('#reachTimeList .autocomplete-item').first();
      await recent.waitFor();
      assert.equal(await recent.getAttribute('data-hhmm'), arriveBy);
      assert.match(await recent.textContent(), /Recent/);

      await again.page.selectOption('#reachDest', 'home');
      await again.page.waitForFunction(
        () => [...document.querySelectorAll('#reachSource option')].map((o) => o.textContent).join('|') === 'Current Location|Office'
      );
      assert.deepEqual(await again.page.locator('#reachSource option').allTextContents(), ['Current Location', 'Office']);
      assert.equal((await reachPrefs()).destination, 'home');
      assert.equal(await again.page.locator('#reachResult').isVisible(), false, 'changing the trip hides the old result');
      await again.page.selectOption('#reachDay', 'tomorrow');
      await waitFor(async () => (await reachPrefs())?.day === 'tomorrow', 'tomorrow to be saved');
      await again.page.evaluate(() => document.getElementById('reachTime').blur());
      await again.page.click('#reachTime');
      const tomorrowItems = again.page.locator('#reachTimeList .autocomplete-item');
      await tomorrowItems.first().waitFor();
      assert.equal(await tomorrowItems.first().getAttribute('data-hhmm'), arriveBy, 'recent time stays first for tomorrow');
      assert.ok(
        (await tomorrowItems.evaluateAll((els) => els.map((el) => el.dataset.hhmm))).includes('09:00'),
        'tomorrow offers morning times'
      );
      assert.equal(await again.page.locator('#reachBody .slot-line').count(), 0, 'changing the trip hides the leave times');
      assert.match(await again.page.textContent('#reachBest'), /Best time to leave: --/);
      assert.deepEqual([...errors, ...again.errors], [], 'script errors in popup');
      await again.page.close();
    } finally {
      mock.fixedDurationSeconds = null;
    }
  });

  test('reach-by: tomorrow accepts a morning arrival that has already passed today', async () => {
    await seed();
    mock.fixedDurationSeconds = 1500;
    try {
      const { page, errors } = await openPage('src/popup.html');
      await page.waitForSelector('#reachCheckBtn:not([disabled])');
      await page.selectOption('#reachDay', 'tomorrow');
      await page.fill('#reachTime', '9:00 AM');
      await page.press('#reachTime', 'Escape');
      mock.routeRequests.length = 0;
      await page.click('#reachCheckBtn');
      await page.waitForFunction(
        () =>
          /Best time to leave: \d/.test(document.getElementById('reachBest').textContent) ||
          /already passed/.test(document.getElementById('reachResult').textContent),
        null,
        { timeout: 30000 }
      );
      assert.doesNotMatch(await page.textContent('#reachResult'), /already passed/);
      assert.match(await page.textContent('#reachBest'), /Best time to leave: \d{1,2}:\d{2}\s[AP]M/);
      const departureTimes = mock.routeRequests.map((req) => req.departureTime).filter(Boolean);
      assert.ok(departureTimes.length >= 1, 'tomorrow samples future departures');
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      assert.ok(
        departureTimes.every((iso) => new Date(iso).getDate() === tomorrow.getDate()),
        `departures should be tomorrow: ${departureTimes.join(', ')}`
      );
      assert.deepEqual(errors, [], 'script errors in popup');
      await page.close();
    } finally {
      mock.fixedDurationSeconds = null;
    }
  });

  test('reach-by: Remind when to leave schedules an alarm before the leave time and unticking clears it', async (t) => {
    const arriveBy = arrivalTwoHoursOut();
    if (!arriveBy) return t.skip('too late in the day for an arrival two hours out');
    await seed({ notificationsEnabled: true, leaveReminderLeadMinutes: 10 });
    mock.fixedDurationSeconds = 1500;
    try {
      const sw = await worker();
      const { page, errors } = await openPage('src/popup.html');
      await page.waitForSelector('#reachCheckBtn:not([disabled])');
      await page.check('#reachRemind');
      await page.fill('#reachTime', arriveBy);
      await page.press('#reachTime', 'Escape');
      await page.click('#reachCheckBtn');
      await page.waitForFunction(() => /Reminder at/.test(document.getElementById('reachResult').textContent), null, {
        timeout: 30000,
      });
      const best = await sw.evaluate(async () => (await chrome.storage.local.get('reachAnalysis')).reachAnalysis.bestSlot);
      const alarmTime = () => sw.evaluate(async () => (await chrome.alarms.get('reach-reminder'))?.scheduledTime ?? null);
      assert.equal(await alarmTime(), best.departTimeMs - 10 * 60_000);

      await page.uncheck('#reachRemind');
      await waitFor(async () => (await alarmTime()) === null, 'the reach reminder to be cleared');
      assert.doesNotMatch(await page.textContent('#reachResult'), /Reminder/);
      assert.deepEqual(errors, [], `script errors in popup: ${errors.join(' | ')}`);
      await page.close();
    } finally {
      mock.fixedDurationSeconds = null;
    }
  });

  test('reach-by: the reminder alarm re-checks the trip and shows a notification', async () => {
    await seed({ notificationsEnabled: true });
    const sw = await worker();
    await sw.evaluate(async () => {
      const departMs = Date.now() + 5 * 60_000;
      const arriveByMs = departMs + 40 * 60_000;
      const d = new Date(arriveByMs);
      const arriveBy = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      await chrome.storage.local.set({
        reachPrefs: { destination: 'work', source: 'address', remind: true, recentTimes: [] },
        reachAnalysis: {
          windowName: 'Home → Work',
          arriveByLabel: '9:00 AM',
          arriveByMs,
          checkedAtMs: Date.now(),
          trip: { destination: 'work', arriveBy, source: 'address' },
          bestSlot: { label: '8:30 AM', departTimeMs: departMs, durationSeconds: 1500, arriveTimeMs: departMs + 1_500_000 },
        },
      });
      // Saving reachPrefs re-syncs (and clears) the reminder alarm; let that finish first.
      await new Promise((r) => setTimeout(r, 500));
      await chrome.notifications.clear('commute-leave-reminder:reach');
      await chrome.alarms.create('reach-reminder', { when: Date.now() + 1000 });
    });
    await waitFor(
      async () => sw.evaluate(async () => 'commute-leave-reminder:reach' in (await chrome.notifications.getAll())),
      'the reach reminder notification',
      20000
    );
  });

  test('reach-by: Current Location sends the browser position as the origin', async (t) => {
    const arriveBy = arrivalTwoHoursOut();
    if (!arriveBy) return t.skip('too late in the day for an arrival two hours out');
    await seed();
    await context.setGeolocation({ latitude: 37.6624, longitude: -121.8747 });
    const { page, errors } = await openPage('src/popup.html');
    await page.waitForSelector('#reachCheckBtn:not([disabled])');
    await page.selectOption('#reachSource', 'current');
    await page.fill('#reachTime', arriveBy);
    await page.press('#reachTime', 'Escape');
    mock.routeRequests.length = 0;
    await page.click('#reachCheckBtn');
    await page.waitForFunction(() => /Best time to leave: \d/.test(document.getElementById('reachBest').textContent), null, {
      timeout: 30000,
    });
    assert.deepEqual(mock.routeRequests[0]?.origin, {
      location: { latLng: { latitude: 37.6624, longitude: -121.8747 } },
    }, `result: ${await page.textContent('#reachBest')}`);
    assert.deepEqual(errors, [], `script errors in popup: ${errors.join(' | ')}`);
    await page.close();
  });

  test('popup disables Check and explains setup when addresses are missing', async () => {
    await seed({
      savedAddresses: [
        { id: 'addr-home', label: 'Home', address: '', placeId: '', latLng: null, source: 'default' },
        BASE_SETTINGS.savedAddresses[1],
      ],
    });
    const { page, errors } = await openPage('src/popup.html');
    await page.waitForSelector('#windowList li');
    await page.waitForSelector('#reachSource option.is-flagged', { state: 'attached' });
    assert.ok(await page.isDisabled('button[data-window-id="win-morning"]'), 'button should be disabled');
    const text = await page.textContent('li:has(button[data-window-id="win-morning"]) .window-result');
    assert.match(text, /Add origin and destination addresses/);
    assert.deepEqual(await page.locator('#reachDest option').allTextContents(), ['Home — no address', 'Work']);
    assert.equal(await page.locator('#reachDest option[value="home"]').getAttribute('class'), 'is-flagged');
    assert.equal(await page.locator('#reachDest').evaluate((el) => el.classList.contains('is-flagged')), false);
    assert.deepEqual(await page.locator('#reachSource option').allTextContents(), ['Current Location', 'Home — no address']);
    assert.equal(await page.locator('#reachSource').evaluate((el) => el.classList.contains('is-flagged')), true);
    assert.match(await page.textContent('#reachResult'), /Add your Home address/);
    await page.selectOption('#reachDest', 'home');
    await page.waitForFunction(() => document.getElementById('reachDest').classList.contains('is-flagged'));
    assert.deepEqual(await page.locator('#reachSource option').allTextContents(), ['Current Location', 'Office']);
    assert.equal(await page.locator('#reachSource').evaluate((el) => el.classList.contains('is-flagged')), false);
    assert.deepEqual(errors, []);
    await page.close();
  });

  test('popup row is compact: title and schedule on one line, two actions, then the result', async () => {
    await seed();
    const { page, errors } = await openPage('src/popup.html');
    await page.waitForSelector('#windowList li');
    const row = page.locator('li:has(button[data-window-id="win-morning"])');
    assert.match(await row.locator('.window-head').textContent(), /Home → Office.*Weekdays • 8:30 AM–10:00 AM/);
    assert.equal(await row.locator('button').count(), 2);
    assert.equal((await row.locator('button[data-window-id]').textContent()).trim(), 'Check');
    assert.equal(await page.locator('.reach-line').count(), 1);
    const fit = await page.locator('.reach-line').evaluate((line) => {
      const boxes = [...line.children].map((el) => el.getBoundingClientRect());
      const mids = boxes.map((box) => (box.top + box.bottom) / 2);
      return {
        midDrift: Math.max(...mids) - Math.min(...mids),
        overflow: line.scrollWidth - line.clientWidth,
      };
    });
    assert.ok(fit.midDrift < 2, `Reach controls are not on one line (mid drift ${fit.midDrift})`);
    assert.ok(fit.overflow <= 1, `reach line overflows by ${fit.overflow}px`);
    assert.equal((await row.locator('button[data-maps-url]').textContent()).trim(), 'Open in Google Maps');
    const url = new URL(await row.locator('button[data-maps-url]').getAttribute('data-maps-url'));
    assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/dir/');
    assert.equal(url.searchParams.get('origin'), BASE_SETTINGS.savedAddresses[0].address);
    assert.equal(url.searchParams.get('destination'), BASE_SETTINGS.savedAddresses[1].address);
    assert.equal(await page.locator('#keyBanner').isVisible(), false);
    assert.deepEqual(errors, [], `script errors in popup: ${errors.join(' | ')}`);
    await page.close();
  });

  test('without an API key the badge and popup turn red, but Open in Google Maps still works', async () => {
    await seed({ googleMapsApiKey: '' });
    const sw = await worker();
    await waitFor(
      async () => (await sw.evaluate(() => chrome.action.getBadgeText({}))) === 'KEY',
      'the red KEY badge'
    );
    const { page, errors } = await openPage('src/popup.html');
    await page.waitForSelector('#windowList li');
    assert.equal(await page.locator('#keyBanner').isVisible(), true);
    assert.match(await page.textContent('#keyBanner'), /API key missing/);
    assert.match(await page.getAttribute('#brandDot', 'class'), /is-alert/);
    assert.ok(await page.isDisabled('button[data-window-id="win-morning"]'));
    assert.equal(await page.isDisabled('li:has(button[data-window-id="win-morning"]) button[data-maps-url]'), false);
    assert.deepEqual(errors, []);
    await page.close();

    // Saving a key clears the badge.
    await seed();
    await waitFor(
      async () => (await sw.evaluate(() => chrome.action.getBadgeText({}))) !== 'KEY',
      'the KEY badge to clear'
    );
  });

  test('Share this plugin opens an inline panel with the store link, message, and share targets', async () => {
    await seed();
    const { page, errors } = await openPage('src/popup.html');
    await page.waitForSelector('#windowList li');
    await page.click('#shareBtn');
    assert.equal(await page.locator('#sharePanel').isVisible(), true);
    assert.equal(await page.locator('#windowList').isVisible(), false);
    const link = await page.inputValue('#shareLink');
    assert.match(link, /^https:\/\/chromewebstore\.google\.com\/detail\/apna-time-aayega\//);
    assert.ok((await page.inputValue('#shareMessage')).includes(link));

    const opened = [];
    await page.evaluate(() => {
      window.__tabs = [];
      chrome.tabs.create = async (opts) => window.__tabs.push(opts.url);
    });
    await page.click('#shareWhatsappBtn');
    await page.click('#shareEmailBtn');
    const tabs = await page.evaluate(() => window.__tabs);
    opened.push(...tabs);
    assert.match(opened[0], /^https:\/\/wa\.me\/\?text=/);
    assert.match(opened[1], /^mailto:\?subject=/);

    await page.click('#shareBackBtn');
    assert.equal(await page.locator('#sharePanel').isVisible(), false);
    assert.equal(await page.locator('#windowList').isVisible(), true);
    assert.deepEqual(errors, [], `script errors in popup: ${errors.join(' | ')}`);
    await page.close();
  });

  test('dashboard Share this plugin card has the store link, message, and share targets', async () => {
    await seed();
    const { page, errors } = await openPage('src/dashboard.html');
    await page.waitForSelector('#toggleAllBtn');
    await expandAll(page);
    await page.locator('#shareLink').waitFor();
    const link = await page.inputValue('#shareLink');
    assert.match(link, /^https:\/\/chromewebstore\.google\.com\/detail\/apna-time-aayega\//);
    assert.ok((await page.inputValue('#shareMessage')).includes(link));

    await page.evaluate(() => {
      window.__tabs = [];
      chrome.tabs.create = async (opts) => window.__tabs.push(opts.url);
    });
    await page.click('#shareWhatsappBtn');
    await page.click('#shareEmailBtn');
    const tabs = await page.evaluate(() => window.__tabs);
    assert.match(tabs[0], /^https:\/\/wa\.me\/\?text=/);
    assert.match(tabs[1], /^mailto:\?subject=/);
    assert.deepEqual(errors, [], `script errors on dashboard share: ${errors.join(' | ')}`);
    await page.close();
  });

  test('an update notice shows the release notes in the popup and dashboard until dismissed', async () => {
    await seed();
    const sw = await worker();
    await sw.evaluate(async () => {
      await chrome.storage.local.set({ updateNotice: { version: '1.0.3', previousVersion: '1.0.2' } });
    });

    const popup = await openPage('src/popup.html');
    await popup.page.locator('#updateNotice').waitFor();
    const popupText = await popup.page.textContent('#updateNotice');
    assert.match(popupText, /Updated from 1.0.2 to 1.0.3/);
    assert.match(popupText, /Time-to-leave reminder/);
    assert.doesNotMatch(popupText, /Developer tooling/);

    const dash = await openPage('src/dashboard.html');
    await dash.page.locator('#updateNotice').waitFor();
    const dashText = await dash.page.textContent('#updateNotice');
    assert.match(dashText, /Updated from 1.0.2 to 1.0.3/);
    assert.match(dashText, /Open in Google Maps/);
    assert.doesNotMatch(dashText, /Developer tooling/);

    await dash.page.click('#dismissUpdateNotice');
    await dash.page.locator('#updateNotice').waitFor({ state: 'hidden' });
    await popup.page.locator('#updateNotice').waitFor({ state: 'hidden' });
    const stillThere = await sw.evaluate(async () => (await chrome.storage.local.get('updateNotice')).updateNotice);
    assert.equal(stillThere, undefined);
    assert.deepEqual(popup.errors, [], `script errors in popup: ${popup.errors.join(' | ')}`);
    assert.deepEqual(dash.errors, [], `script errors in dashboard: ${dash.errors.join(' | ')}`);
    await popup.page.close();
    await dash.page.close();
  });

  test('an analysis schedules a time-to-leave reminder before the best slot, and settings can remove it', async () => {
    await seed({ notificationsEnabled: true, leaveReminderEnabled: true, leaveReminderLeadMinutes: 10 });
    const dash = await runAnalysisFromDashboard();
    assert.deepEqual(dash.errors, []);
    await dash.page.close();
    const sw = await worker();
    const best = (await storedAnalysis()).bestSlot;
    const alarmTime = async () =>
      sw.evaluate(async () => (await chrome.alarms.get('leave-reminder:win-morning'))?.scheduledTime ?? null);
    await waitFor(async () => (await alarmTime()) !== null, 'the leave reminder alarm');
    assert.equal(await alarmTime(), best.departTimeMs - 10 * 60_000);

    // Turning the reminder off clears it.
    await sw.evaluate(async () => {
      const { commuteSettings } = await chrome.storage.local.get('commuteSettings');
      await chrome.storage.local.set({ commuteSettings: { ...commuteSettings, leaveReminderEnabled: false } });
    });
    await waitFor(async () => (await alarmTime()) === null, 'the leave reminder alarm to be cleared');
  });

  test('when the reminder alarm fires it re-checks traffic and shows a notification', async () => {
    await seed({ notificationsEnabled: true, leaveReminderEnabled: true, leaveReminderLeadMinutes: 10 });
    const sw = await worker();
    const departTimeMs = Date.now() + 5 * 60_000;
    await sw.evaluate(async (departMs) => {
      const analysis = {
        windowId: 'win-morning',
        windowName: 'Home → Office',
        bestSlot: { label: '9:15 AM', departTimeMs: departMs, durationSeconds: 1500, arriveTimeMs: departMs + 1_500_000 },
      };
      await chrome.storage.local.set({ analysesByWindow: { 'win-morning': analysis } });
      await chrome.notifications.clear('commute-leave-reminder:win-morning');
      await chrome.alarms.create('leave-reminder:win-morning', { when: Date.now() + 1000 });
    }, departTimeMs);
    await waitFor(
      async () =>
        sw.evaluate(async () => 'commute-leave-reminder:win-morning' in (await chrome.notifications.getAll())),
      'the leave reminder notification',
      20000
    );
  });

  test('editing a travel window saves its new origin', async () => {
    await seed();
    const { page, errors } = await openPage('src/dashboard.html');
    await expandAll(page);
    const row = page.locator('#windowRows li[data-id="win-morning"]');
    await row.getByRole('button', { name: 'Edit', exact: true }).click();
    await row.locator('select[data-role="origin"]').selectOption('addr-work');
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    await waitFor(async () => {
      const saved = (await storedSettings()).travelWindows.find((w) => w.id === 'win-morning');
      return saved?.originAddressId === 'addr-work';
    }, 'the window origin to be saved');
    assert.deepEqual(errors, [], `script errors: ${errors.join(' | ')}`);
    await page.close();
  });

  test('a travel window whose end is not after its start is rejected without saving', async () => {
    await seed();
    const before = await storedSettings();
    const { page, errors } = await openPage('src/dashboard.html');
    await expandAll(page);
    const row = page.locator('#windowRows li[data-id="win-morning"]');
    await row.getByRole('button', { name: 'Edit', exact: true }).click();
    await row.locator('input[data-role="end"]').fill('07:00');
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction(() => /Window end must be after window start/.test(document.body.textContent));
    const after = await storedSettings();
    assert.deepEqual(after.travelWindows, before.travelWindows, 'travel windows should not change');
    assert.deepEqual(errors, [], `script errors: ${errors.join(' | ')}`);
    await page.close();
  });

  test('address autocomplete offers places and a clicked suggestion fills the address', async () => {
    await seed();
    const placesBefore = mock.placesRequests.length;
    const { page, errors } = await openPage('src/dashboard.html');
    await expandAll(page);
    await page.click('#addAddressBtn');
    const row = page.locator('#addressRows li').last();
    const input = row.locator('input[data-role="address"]');
    await input.fill('1 Main');
    const list = row.locator('.autocomplete-list');
    await list.locator('.autocomplete-item').nth(1).waitFor({ state: 'visible' });
    // The open list must not extend past its section card, which clips overflow.
    // The last suggestion must be the top element at its centre, so no clipping ancestor covers it.
    const lastBox = await list.locator('.autocomplete-item').nth(1).boundingBox();
    const topText = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest('.autocomplete-item')?.textContent ?? null,
      [lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2]
    );
    assert.ok(topText?.includes('1 Main Plaza'), `the last suggestion is hidden under another element (top here: ${topText})`);
    await row.locator('.autocomplete-item', { hasText: '1 Main St' }).click({ timeout: 5000 });
    assert.equal(await input.inputValue(), '1 Main St, Pleasanton, CA, USA');
    await row.locator('input[data-role="label"]').fill('Test Home');
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    await waitFor(async () => {
      const saved = (await storedSettings()).savedAddresses;
      return saved.some((a) => a.label === 'Test Home' && a.placeId === 'ChIJmock1');
    }, 'the picked place to be saved with its place id');
    assert.ok(mock.placesRequests.length > placesBefore, 'autocomplete should call the Places API');
    assert.deepEqual(errors, [], `script errors: ${errors.join(' | ')}`);
    await page.close();
  });

  test('a new address saved in the address book is stored', async () => {
    await seed();
    const { page, errors } = await openPage('src/dashboard.html');
    await expandAll(page);
    await page.click('#addAddressBtn');
    const row = page.locator('#addressRows li').last();
    await row.locator('input[data-role="label"]').fill('Gym');
    await row.locator('input[data-role="address"]').fill('10 Oak Ave, Dublin, CA');
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    await waitFor(async () => {
      const saved = (await storedSettings()).savedAddresses;
      return saved.some((a) => a.label === 'Gym' && a.address === '10 Oak Ave, Dublin, CA');
    }, 'the new address to be saved');
    assert.deepEqual(errors, [], `script errors: ${errors.join(' | ')}`);
    await page.close();
  });
});
