/**
 * Background MV3 service worker:
 * - Schedules a daily check per enabled Travel Window
 * - Runs the commute analysis (Routes API + manual busy times) for a window
 * - Updates the toolbar badge and sends the morning notification
 */

import { checkTimeFor, formatDuration, formatTimeDisplay, getNextDailyAlarmMs } from './lib/time.js';
import { DEV_QUERY_FLAG, DEV_RELOAD_MESSAGE, DEV_REOPEN_KEY } from './lib/devReload.js';
import {
  evaluateCommuteWindow,
  findTravelWindow,
  getActiveWindow,
  isWindowConfigured,
  windowLabel,
} from './lib/predictor.js';
import {
  REMINDER_ALARM_PREFIX,
  REMINDER_NOTIFICATION_PREFIX,
  buildReminderNotification,
  isReminderStale,
  planLeaveReminder,
} from './lib/reminder.js';
import { REACH_ALARM, evaluateReachTrip } from './lib/reach.js';
import { QUOTA_USER_MESSAGE, RoutesQuotaError, isQuotaError, pacificDateKey } from './lib/quota.js';
import {
  LEGACY_STORAGE_KEYS,
  REACH_PREFS_KEY,
  getReachState,
  getState,
  saveReachAnalysis,
  saveWindowAnalysis,
  getSettings,
} from './lib/storage.js';
import {
  UPDATE_NOTICE_KEY,
  UPDATE_NOTIFICATION_ID,
  shouldAnnounceUpdate,
  updateNotificationCopy,
} from './lib/updateNotice.js';

const WINDOW_ALARM_PREFIX = 'commute-window:';
const NOTIFICATION_ID = 'commute-daily-recommendation';

/**
 * Keeps one "time to leave" alarm per window, derived from that window's latest analysis.
 * Safe to call any time (after an analysis, a settings change, startup): alarms that are no
 * longer wanted are cleared and the rest are re-created at the right time.
 */
export async function syncLeaveReminders() {
  const { settings, analysesByWindow } = await getState();
  const wanted = new Map();
  if (settings.notificationsEnabled && settings.leaveReminderEnabled) {
    for (const win of settings.travelWindows) {
      if (!win.enabled) continue;
      const plan = planLeaveReminder({
        analysis: analysesByWindow[win.id],
        leadMinutes: settings.leaveReminderLeadMinutes,
      });
      if (plan) wanted.set(`${REMINDER_ALARM_PREFIX}${win.id}`, plan.when);
    }
  }
  for (const alarm of await chrome.alarms.getAll()) {
    if (alarm.name.startsWith(REMINDER_ALARM_PREFIX) && !wanted.has(alarm.name)) {
      await chrome.alarms.clear(alarm.name);
    }
  }
  for (const [name, when] of wanted) {
    await chrome.alarms.create(name, { when });
  }
}

/**
 * Fires shortly before the planned departure: re-checks traffic, then notifies.
 */
async function handleLeaveReminder(windowId) {
  const { settings, analysesByWindow } = await getState();
  const win = findTravelWindow(settings, windowId);
  const planned = analysesByWindow[windowId];
  if (!win?.enabled || !settings.notificationsEnabled || !settings.leaveReminderEnabled) return;
  if (isReminderStale({ planned })) return;

  // Re-check for current traffic. If it fails (offline, quota), fall back to the planned slot.
  const fresh = await runCommuteAnalysis({ windowId, targetDateMode: 'today' }).catch(() => null);
  const content = buildReminderNotification({
    windowName: windowLabel(settings, win),
    planned,
    fresh,
  });
  if (!content) return;

  await chrome.notifications.create(`${REMINDER_NOTIFICATION_PREFIX}${windowId}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: content.title,
    message: content.message,
    priority: 2,
  });
}

const REACH_NOTIFICATION_ID = `${REMINDER_NOTIFICATION_PREFIX}reach`;

/**
 * Keeps the popup's "Remind when to leave" alarm in step with the latest reach check and the
 * checkbox. Returns the planned reminder time, or null when none is set.
 */
export async function syncReachReminder() {
  const [{ prefs, analysis }, settings] = await Promise.all([getReachState(), getSettings()]);
  const plan =
    prefs.remind && settings.notificationsEnabled
      ? planLeaveReminder({ analysis, leadMinutes: settings.leaveReminderLeadMinutes })
      : null;
  if (plan) await chrome.alarms.create(REACH_ALARM, { when: plan.when });
  else await chrome.alarms.clear(REACH_ALARM);
  return plan?.when ?? null;
}

export async function runReachCheck(trip) {
  if (await routesQuotaClosed()) throw new RoutesQuotaError(QUOTA_USER_MESSAGE);
  const settings = await getSettings();
  let analysis;
  try {
    analysis = await evaluateReachTrip({ settings, trip, now: new Date() });
  } catch (err) {
    if (!isQuotaError(err)) throw err;
    await rememberRoutesQuota();
    throw new RoutesQuotaError(QUOTA_USER_MESSAGE);
  }
  await saveReachAnalysis(analysis);
  const reminderAt = await syncReachReminder();
  return { analysis, reminderAt };
}

/**
 * Fires shortly before the reach trip's departure: re-checks traffic for the same trip, then notifies.
 */
async function handleReachReminder() {
  const [{ prefs, analysis: planned }, settings] = await Promise.all([getReachState(), getSettings()]);
  if (!prefs.remind || !settings.notificationsEnabled || !planned?.trip) return;
  if (isReminderStale({ planned })) return;

  // A closed quota skips the re-check; the reminder then uses the departure found earlier.
  let fresh = null;
  if (!(await routesQuotaClosed())) {
    fresh = await evaluateReachTrip({ settings, trip: planned.trip, now: new Date() }).catch(async (err) => {
      if (isQuotaError(err)) await rememberRoutesQuota();
      return null;
    });
  }
  if (fresh) await saveReachAnalysis(fresh);
  const content = buildReminderNotification({
    windowName: `${planned.windowName} by ${planned.arriveByLabel}`,
    planned,
    fresh,
  });
  if (!content) return;

  await chrome.notifications.create(REACH_NOTIFICATION_ID, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: content.title,
    message: content.message,
    priority: 2,
  });
}

/**
 * Replaces every window alarm with one alarm per enabled Travel Window.
 */
export async function syncAllWindowAlarms() {
  const settings = await getSettings();
  for (const alarm of await chrome.alarms.getAll()) {
    if (alarm.name.startsWith(WINDOW_ALARM_PREFIX)) {
      await chrome.alarms.clear(alarm.name);
    }
  }

  const scheduled = [];
  const now = new Date();
  for (const win of settings.travelWindows) {
    if (!win.enabled) continue;
    const when = getNextDailyAlarmMs({
      checkTime: checkTimeFor(win.windowStart),
      activeDays: win.days,
      now,
    });
    await chrome.alarms.create(`${WINDOW_ALARM_PREFIX}${win.id}`, { when });
    scheduled.push({ windowId: win.id, scheduledTime: when });
  }
  await syncLeaveReminders();
  return scheduled;
}

const KEY_BADGE_TEXT = 'KEY';
const QUOTA_BADGE_TEXT = 'MAX';
const QUOTA_DAY_KEY = 'routesQuotaDay';
const QUOTA_NOTIFICATION_ID = 'commute-quota-exceeded';
const BADGE_RED = '#DC2626';

/** True after a 429 until the Pacific-time day rolls over, which is when Google resets the quota. */
async function routesQuotaClosed() {
  const stored = await chrome.storage.local.get(QUOTA_DAY_KEY);
  return stored[QUOTA_DAY_KEY] === pacificDateKey();
}

/** Remembers the closed day and turns the toolbar badge red so the popup is not the only signal. */
async function rememberRoutesQuota() {
  await chrome.storage.local.set({ [QUOTA_DAY_KEY]: pacificDateKey() });
  await chrome.action.setBadgeText({ text: QUOTA_BADGE_TEXT });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_RED });
}

async function notifyRoutesQuota() {
  const settings = await getSettings();
  if (!settings.notificationsEnabled) return;
  await chrome.notifications.create(QUOTA_NOTIFICATION_ID, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: 'Google Maps quota used up',
    message: QUOTA_USER_MESSAGE,
    priority: 1,
  });
}

/**
 * Shows a red "KEY" badge while no Google Maps API key is saved, and removes it once one is.
 */
export async function syncKeyBadge() {
  const settings = await getSettings();
  if (!settings.googleMapsApiKey) {
    await chrome.action.setBadgeText({ text: KEY_BADGE_TEXT });
    await chrome.action.setBadgeBackgroundColor({ color: BADGE_RED });
    return;
  }
  const badge = await chrome.action.getBadgeText({});
  if (badge === KEY_BADGE_TEXT) {
    await chrome.action.setBadgeText({ text: '' });
  }
  if (badge === QUOTA_BADGE_TEXT && !(await routesQuotaClosed())) {
    await chrome.action.setBadgeText({ text: '' });
  }
}

async function updateBadge(analysis) {
  if (!analysis.bestSlot) {
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setBadgeBackgroundColor({ color: BADGE_RED });
    return;
  }

  const [hStr, mStr] = analysis.bestSlot.slotKey.split(':');
  await chrome.action.setBadgeText({ text: `${Number(hStr) % 12 || 12}:${mStr}` });
  await chrome.action.setBadgeBackgroundColor({
    color: analysis.allSlotsConflicting ? '#D97706' : '#0F766E',
  });
}

async function sendRecommendationNotification(analysis) {
  const best = analysis.bestSlot;
  if (!best) return;

  const duration = formatDuration(best.durationSeconds);
  const title = analysis.allSlotsConflicting
    ? `${analysis.windowName}: closest leave ${best.label} (${duration})`
    : `${analysis.windowName}: leave at ${best.label} (${duration})`;

  const conflictLine = analysis.allSlotsConflicting
    ? `All slots overlap meetings (least overlap: ${best.totalOverlapMinutes}m).`
    : `Arrive ~${formatTimeDisplay(best.arriveTimeMs)} • No meeting conflicts`;

  const delayMin = Math.round((best.trafficDelaySeconds || 0) / 60);
  const trafficLine = delayMin > 0 ? `+${delayMin}m traffic vs baseline` : 'Normal traffic conditions';

  await chrome.notifications.create(NOTIFICATION_ID, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title,
    message: `${conflictLine}\n${trafficLine} via ${best.routeDescription}`,
    priority: 2,
  });
}

/**
 * Analyzes one Travel Window: the given window ID, or the active window when none is given.
 */
export async function runCommuteAnalysis({ windowId = null, targetDateMode = 'auto', notify = false } = {}) {
  const { settings } = await getState();
  if (windowId && !findTravelWindow(settings, windowId)) {
    throw new Error('That travel window no longer exists.');
  }
  const travelWindow = windowId ? findTravelWindow(settings, windowId) : getActiveWindow(settings);
  if (!travelWindow) {
    throw new Error('Add a travel window in the dashboard first.');
  }

  if (!isWindowConfigured(settings, travelWindow)) {
    const name = windowLabel(settings, travelWindow);
    if (!settings.googleMapsApiKey) {
      await syncKeyBadge();
    } else {
      await chrome.action.setBadgeText({ text: 'CFG' });
      await chrome.action.setBadgeBackgroundColor({ color: '#475569' });
    }
    if (notify && settings.notificationsEnabled) {
      await chrome.notifications.create(NOTIFICATION_ID, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon128.png'),
        title: 'Apna Time Aayega setup incomplete',
        message: 'Open the dashboard to add your Google Maps API key and both addresses.',
        priority: 1,
      });
    }
    throw new Error(`Add a Google Maps API key and both addresses for "${name}".`);
  }

  if (await routesQuotaClosed()) {
    await rememberRoutesQuota();
    if (notify) await notifyRoutesQuota();
    throw new RoutesQuotaError(QUOTA_USER_MESSAGE);
  }

  let analysis;
  try {
    analysis = await evaluateCommuteWindow({
      settings,
      travelWindow,
      targetDateMode,
      includeNowCheck: true,
      now: new Date(),
    });
  } catch (err) {
    if (!isQuotaError(err)) throw err;
    await rememberRoutesQuota();
    if (notify) await notifyRoutesQuota();
    throw new RoutesQuotaError(QUOTA_USER_MESSAGE);
  }

  await saveWindowAnalysis(analysis.windowId, analysis);
  await updateBadge(analysis);
  await syncLeaveReminders();
  if (notify && settings.notificationsEnabled) {
    await sendRecommendationNotification(analysis);
  }
  return analysis;
}

/**
 * Dev only: after a dev-triggered extension reload, bring the dashboard tab back.
 */
async function reopenDashboardAfterDevReload() {
  const stored = await chrome.storage.local.get(DEV_REOPEN_KEY);
  if (!stored[DEV_REOPEN_KEY]) return;
  await chrome.storage.local.remove(DEV_REOPEN_KEY);
  await chrome.tabs.create({
    url: `${chrome.runtime.getURL('src/dashboard.html')}?${DEV_QUERY_FLAG}`,
  });
}
reopenDashboardAfterDevReload().catch(console.error);

/**
 * After a real version bump, remember a pending notice and, when desktop notifications
 * are on, tell the user once. Same-version reloads and first installs do nothing here.
 */
export async function announceInstalledUpdate(details) {
  const version = chrome.runtime.getManifest().version;
  if (!shouldAnnounceUpdate(details, version)) return;
  const previousVersion = details.previousVersion;
  await chrome.storage.local.set({ [UPDATE_NOTICE_KEY]: { version, previousVersion } });
  const settings = await getSettings();
  if (!settings.notificationsEnabled) return;
  const copy = updateNotificationCopy({ version, previousVersion });
  await chrome.notifications.create(UPDATE_NOTIFICATION_ID, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: copy.title,
    message: copy.message,
    priority: 1,
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  chrome.storage.local.remove(LEGACY_STORAGE_KEYS).catch(console.error);
  syncAllWindowAlarms().catch(console.error);
  syncKeyBadge().catch(console.error);
  announceInstalledUpdate(details).catch(console.error);
});

// Badges do not survive a browser restart, so restore the red state on startup.
chrome.runtime.onStartup.addListener(() => {
  syncAllWindowAlarms().catch(console.error);
  syncKeyBadge().catch(console.error);
});

// Saving or clearing the key in the dashboard flips the red state immediately.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.commuteSettings) {
    syncKeyBadge().catch(console.error);
    syncLeaveReminders().catch(console.error);
  }
  if (area === 'local' && (changes.commuteSettings || changes[REACH_PREFS_KEY])) {
    syncReachReminder().catch(console.error);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === REACH_ALARM) {
    try {
      await handleReachReminder();
    } catch (err) {
      console.error('Reach reminder failed:', err);
    }
    return;
  }
  if (alarm.name.startsWith(REMINDER_ALARM_PREFIX)) {
    try {
      await handleLeaveReminder(alarm.name.slice(REMINDER_ALARM_PREFIX.length));
    } catch (err) {
      console.error('Leave reminder failed:', err);
    }
    return;
  }
  if (!alarm.name.startsWith(WINDOW_ALARM_PREFIX)) return;
  const windowId = alarm.name.slice(WINDOW_ALARM_PREFIX.length);
  try {
    await runCommuteAnalysis({ windowId, targetDateMode: 'today', notify: true });
  } catch (err) {
    if (isQuotaError(err)) console.info(`Scheduled commute check skipped for ${windowId}: ${err.message}`);
    else console.error(`Scheduled commute check failed for ${windowId}:`, err);
  } finally {
    await syncAllWindowAlarms();
  }
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (
    notificationId === NOTIFICATION_ID ||
    notificationId === UPDATE_NOTIFICATION_ID ||
    notificationId === QUOTA_NOTIFICATION_ID ||
    notificationId.startsWith(REMINDER_NOTIFICATION_PREFIX)
  ) {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/dashboard.html') });
    chrome.notifications.clear(notificationId);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case 'RUN_ANALYSIS': {
        const analysis = await runCommuteAnalysis({
          windowId: message.windowId || null,
          targetDateMode: message.targetDateMode || 'auto',
          notify: Boolean(message.notify),
        });
        sendResponse({ ok: true, analysis });
        break;
      }
      case 'RUN_REACH': {
        sendResponse({ ok: true, ...(await runReachCheck(message.trip)) });
        break;
      }
      case 'RESCHEDULE_ALARM': {
        sendResponse({ ok: true, scheduled: await syncAllWindowAlarms() });
        break;
      }
      case 'GET_NEXT_ALARM': {
        const windowAlarms = (await chrome.alarms.getAll())
          .filter((a) => a.name.startsWith(WINDOW_ALARM_PREFIX))
          .sort((a, b) => a.scheduledTime - b.scheduledTime);
        sendResponse({
          ok: true,
          scheduledTime: windowAlarms[0]?.scheduledTime || null,
          alarms: windowAlarms.map((a) => ({
            windowId: a.name.slice(WINDOW_ALARM_PREFIX.length),
            scheduledTime: a.scheduledTime,
          })),
        });
        break;
      }
      case DEV_RELOAD_MESSAGE: {
        // Dev only: flag the dashboard for reopening, then reload the extension.
        await chrome.storage.local.set({ [DEV_REOPEN_KEY]: true });
        sendResponse({ ok: true });
        setTimeout(() => chrome.runtime.reload(), 100);
        break;
      }
      default:
        sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });
  return true;
});
