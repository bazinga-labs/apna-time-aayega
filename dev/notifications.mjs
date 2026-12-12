#!/usr/bin/env node
/**
 * Shows the leave reminders for real: plants two artificial trips and fires both
 * desktop notifications 30 seconds later.
 *
 *   ./run_tests.sh --notifications
 *
 * Opens Playwright's Chromium with this extension loaded (a throwaway profile, not your
 * Chrome). The usual planner will not schedule anything sooner than a minute out, so this
 * creates the alarms directly. The notification text still uses a 10 minute lead: the
 * departure is 10 minutes after the popup.
 *
 * No Google route call is made. The re-check finds no API key and the notification uses
 * the planted departure. Leave the window open until the notifications appear. Close it,
 * or press Ctrl+C, to stop.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLAYWRIGHT_ENTRY = join(ROOT, 'e2e', 'node_modules', 'playwright', 'index.mjs');
const FIRE_IN_MS = 30_000;
const LEAD_MS = 10 * 60_000;

const { chromium } = await import(pathToFileURL(PLAYWRIGHT_ENTRY).href);
const profile = mkdtempSync(join(tmpdir(), 'cwp-notifications-'));

const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: false,
  viewport: null,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    '--no-first-run',
    '--no-default-browser-check',
  ],
});

let closed = false;
async function shutdown(code = 0) {
  if (closed) return;
  closed = true;
  await context.close().catch(() => {});
  rmSync(profile, { recursive: true, force: true });
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
context.on('close', () => shutdown(0));

const worker =
  context.serviceWorkers()[0] ||
  (await context.waitForEvent('serviceworker', { timeout: 30_000 }).catch(() => null));
if (!worker) {
  console.error('The extension background worker did not start.');
  await shutdown(1);
}

const scheduled = await worker.evaluate(
  async ({ fireInMs, leadMs }) => {
    const fireAt = Date.now() + fireInMs;
    const depart = fireAt + leadMs;
    const label = new Date(depart).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const slot = (durationMin) => ({
      label,
      departTimeMs: depart,
      durationSeconds: durationMin * 60,
      arriveTimeMs: depart + durationMin * 60_000,
      trafficDelaySeconds: 4 * 60,
    });

    await chrome.storage.local.set({
      commuteSettings: {
        notificationsEnabled: true,
        leaveReminderEnabled: true,
        leaveReminderLeadMinutes: 10,
        googleMapsApiKey: '',
      },
      reachPrefs: { destination: 'work', source: 'address', remind: true, recentTimes: [] },
      reachAnalysis: {
        windowName: 'Home → Work',
        arriveByLabel: '6:00 PM',
        arriveByMs: depart + 56 * 60_000,
        checkedAtMs: Date.now(),
        trip: { destination: 'work', arriveBy: '18:00', source: 'address' },
        bestSlot: slot(56),
      },
      analysesByWindow: {
        'win-morning': {
          windowId: 'win-morning',
          windowName: 'Home → Office',
          bestSlot: { ...slot(34), slotKey: '08:30' },
        },
      },
    });

    // Saving settings re-syncs alarms, and the planner refuses anything under a minute,
    // so it clears whatever we create. Keep putting them back until that sync has finished.
    const names = ['reach-reminder', 'leave-reminder:win-morning'];
    await chrome.notifications.clear('commute-leave-reminder:reach');
    await chrome.notifications.clear('commute-leave-reminder:win-morning');
    const guardUntil = Date.now() + 2_000;
    while (Date.now() < guardUntil) {
      for (const name of names) {
        const alarm = await chrome.alarms.get(name);
        if (!alarm || Math.abs(alarm.scheduledTime - fireAt) > 1_000) {
          await chrome.alarms.create(name, { when: fireAt });
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    const alarms = await chrome.alarms.getAll();
    return alarms
      .filter((alarm) => alarm.name === 'reach-reminder' || alarm.name.startsWith('leave-reminder:'))
      .map((alarm) => ({ name: alarm.name, inMs: alarm.scheduledTime - Date.now() }));
  },
  { fireInMs: FIRE_IN_MS, leadMs: LEAD_MS }
);

if (scheduled.length < 2) {
  console.error('The reminders were not scheduled.', scheduled);
  await shutdown(1);
}

console.log('Two desktop notifications will appear in about 30 seconds:');
console.log('  - Reach: Home → Work by 6:00 PM');
console.log('  - Home → Office');
console.log('Each says to leave in 10 minutes. Close the Chromium window, or press Ctrl+C, when you are done.');
for (const alarm of scheduled) {
  console.log(`  scheduled ${alarm.name} in ${Math.round(alarm.inMs / 1000)}s`);
}

const seen = await worker.evaluate(async () => {
  const wanted = ['commute-leave-reminder:reach', 'commute-leave-reminder:win-morning'];
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const all = await chrome.notifications.getAll();
    if (wanted.every((id) => id in all)) return wanted.filter((id) => id in all);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const all = await chrome.notifications.getAll();
  return wanted.filter((id) => id in all);
});

if (seen.length === 2) {
  console.log('Both notifications are up.');
} else {
  console.log(`Notifications showing: ${seen.length ? seen.join(', ') : 'none yet'}. The window stays open.`);
}

await new Promise((resolve) => {
  if (closed) resolve();
  else context.once('close', resolve);
});
