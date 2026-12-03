/**
 * Toolbar popup: a "Reach Home|Work today by" check, one compact row per Travel Window
 * (check, open in Maps, last result), a red banner while the API key is missing, an update
 * notice after a version bump, and an inline "Share this plugin" panel. Home and Work are
 * flagged in the Reach and From dropdowns when that address is missing or invalid.
 */
import { formatClockTime, formatLocalDateKey, formatTimeDisplay } from './lib/time.js';
import { getReachState, getState, saveReachPrefs } from './lib/storage.js';
import {
  REACH_DESTINATIONS,
  SOURCE_ADDRESS,
  SOURCE_CURRENT,
  buildTimeSuggestions,
  otherDestination,
  parseArriveTime,
  reachAddressProblemText,
  reachDestinationOptions,
  reachResultText,
  reachSourceOptions,
  rememberArriveTime,
  resolveReachAddress,
} from './lib/reach.js';
import { planLeaveReminder } from './lib/reminder.js';
import { attachTimeAutocomplete } from './lib/timeAutocomplete.js';
import { hasWindowEndpoints, isWindowConfigured, resolveWindowEndpoints, windowLabel } from './lib/predictor.js';
import { buildMapsDirectionsUrl } from './lib/maps.js';
import { bindShareActions, fillShareFields } from './lib/share.js';
import { mountUpdateNotice } from './lib/updateNotice.js';

const DAY_NAMES = ['Su', 'M', 'T', 'W', 'Th', 'F', 'Sa'];
const WEEKDAYS = [1, 2, 3, 4, 5];

const subtitle = document.getElementById('subtitle');
const windowList = document.getElementById('windowList');
const emptyState = document.getElementById('emptyState');
const errorBanner = document.getElementById('errorBanner');
const keyBanner = document.getElementById('keyBanner');
const brandDot = document.getElementById('brandDot');
const mainContent = document.getElementById('mainContent');
const popupFooter = document.getElementById('popupFooter');
const sharePanel = document.getElementById('sharePanel');

const CHECK_LABEL = 'Check Commute';
const MAPS_LABEL = 'Open in Google Maps';

function openTab(url) {
  chrome.tabs.create({ url });
}

function openDashboard() {
  openTab(chrome.runtime.getURL('src/dashboard.html'));
}

document.getElementById('openDashboardBtn').addEventListener('click', openDashboard);
document.getElementById('dashboardLinkBtn').addEventListener('click', openDashboard);
document.getElementById('addKeyBtn').addEventListener('click', openDashboard);

function showError(message) {
  errorBanner.textContent = message;
  errorBanner.classList.remove('hidden');
}

function clearError() {
  errorBanner.textContent = '';
  errorBanner.classList.add('hidden');
}

function daysLabel(days) {
  const set = new Set(days);
  if (set.size === 7) return 'Every day';
  if (WEEKDAYS.every((d) => set.has(d)) && set.size === WEEKDAYS.length) return 'Weekdays';
  return [1, 2, 3, 4, 5, 6, 0]
    .filter((d) => set.has(d))
    .map((d) => DAY_NAMES[d])
    .join(' ');
}

function resultText(analysis) {
  if (!analysis?.bestSlot) return 'No check yet';
  const now = analysis.nowDurationSeconds == null ? '--' : Math.round(analysis.nowDurationSeconds / 60);
  const day = analysis.rolledToTomorrow ? ' (tomorrow)' : '';
  return `Now: ${now} mins ; Best time to leave ${analysis.bestSlot.label}${day}`;
}

function buildRow(win, name, analysis, { configured, hasKey, mapsUrl }) {
  const li = document.createElement('li');
  li.className = `window-row${win.enabled ? '' : ' is-off'}`;

  const head = document.createElement('div');
  head.className = 'window-head';
  const title = document.createElement('span');
  title.className = 'window-name';
  title.textContent = name;
  const meta = document.createElement('span');
  meta.className = 'window-meta';
  meta.textContent = `${daysLabel(win.days)} • ${formatClockTime(win.windowStart)}–${formatClockTime(win.windowEnd)}${win.enabled ? '' : ' • off'}`;
  head.append(title, meta);

  const actions = document.createElement('div');
  actions.className = 'window-actions';

  const check = document.createElement('button');
  check.type = 'button';
  check.className = 'btn btn-primary btn-sm';
  check.textContent = CHECK_LABEL;
  check.dataset.windowId = win.id;
  check.disabled = !configured;

  const maps = document.createElement('button');
  maps.type = 'button';
  maps.className = 'btn btn-secondary btn-sm';
  maps.textContent = MAPS_LABEL;
  maps.dataset.mapsUrl = mapsUrl || '';
  maps.disabled = !mapsUrl;

  actions.append(check, maps);

  const result = document.createElement('p');
  result.className = 'window-result';
  if (configured) result.textContent = resultText(analysis);
  else if (!hasKey) result.textContent = 'Add your Google Maps API key in the dashboard';
  else result.textContent = 'Add origin and destination addresses in the dashboard';

  li.append(head, actions, result);
  return li;
}

function mapsUrlFor(settings, win) {
  if (!hasWindowEndpoints(settings, win)) return null;
  const { originEntry, destEntry } = resolveWindowEndpoints(settings, win);
  return buildMapsDirectionsUrl(originEntry, destEntry);
}

async function render() {
  const { settings, analysesByWindow } = await getState();
  const windows = [...settings.travelWindows].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  const hasKey = Boolean(settings.googleMapsApiKey);
  subtitle.textContent = windows.length === 1 ? '1 travel window' : `${windows.length} travel windows`;
  keyBanner.classList.toggle('hidden', hasKey);
  brandDot.classList.toggle('is-alert', !hasKey);
  windowList.innerHTML = '';
  emptyState.classList.toggle('hidden', windows.length > 0);

  for (const win of windows) {
    windowList.appendChild(
      buildRow(
        win,
        windowLabel(settings, win),
        analysesByWindow[win.id] || null,
        {
          configured: isWindowConfigured(settings, win),
          hasKey,
          mapsUrl: mapsUrlFor(settings, win),
        }
      )
    );
  }
}

windowList.addEventListener('click', async (e) => {
  const mapsButton = e.target.closest('button[data-maps-url]');
  if (mapsButton) {
    if (!mapsButton.disabled && mapsButton.dataset.mapsUrl) openTab(mapsButton.dataset.mapsUrl);
    return;
  }
  const button = e.target.closest('button[data-window-id]');
  if (!button || button.disabled) return;
  clearError();
  button.disabled = true;
  button.textContent = 'Checking...';
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'RUN_ANALYSIS',
      windowId: button.dataset.windowId,
      targetDateMode: 'auto',
    });
    if (!response?.ok) throw new Error(response?.error || 'Analysis failed.');
    await render();
  } catch (err) {
    showError(err?.message || String(err));
  } finally {
    button.disabled = false;
    button.textContent = CHECK_LABEL;
  }
});

// Reach Home|Work today by <time> from <source>
const reachDest = document.getElementById('reachDest');
const reachTime = document.getElementById('reachTime');
const reachSource = document.getElementById('reachSource');
const reachCheckBtn = document.getElementById('reachCheckBtn');
const reachRemind = document.getElementById('reachRemind');
const reachResult = document.getElementById('reachResult');
const REACH_CHECK_LABEL = 'Check';

const reach = { settings: null, prefs: null, analysis: null };

function fillSelect(select, options, selected) {
  select.innerHTML = '';
  for (const { value, label, issue } of options) {
    const option = new Option(label, value, false, value === selected);
    if (issue) {
      option.className = 'is-flagged';
      option.dataset.issue = issue;
    }
    select.append(option);
  }
  const selectedIssue = options.find((o) => o.value === select.value)?.issue || '';
  select.classList.toggle('is-flagged', Boolean(selectedIssue));
  select.title =
    selectedIssue === 'invalid'
      ? 'This address looks invalid. Update it in the dashboard.'
      : selectedIssue === 'missing'
        ? 'Add this address in the dashboard.'
        : '';
}

function fillDestinationOptions() {
  fillSelect(reachDest, reachDestinationOptions(reach.settings), reach.prefs.destination);
}

function fillSourceOptions() {
  fillSelect(reachSource, reachSourceOptions(reach.settings, reach.prefs.destination), reach.prefs.source);
}

function setReachMessage(text, { alert = false, note = '' } = {}) {
  reachResult.textContent = text;
  reachResult.classList.toggle('is-alert', alert);
  reachResult.classList.toggle('hidden', !text);
  if (note) {
    const small = document.createElement('small');
    small.textContent = note;
    reachResult.append(small);
  }
}

/** What stops a check before it starts, e.g. a missing address; '' when ready. */
function reachSetupHint() {
  const { settings, prefs } = reach;
  if (!settings.googleMapsApiKey) return 'Add your Google Maps API key in the dashboard.';
  const destProblem = reachAddressProblemText(
    resolveReachAddress(settings, prefs.destination),
    REACH_DESTINATIONS[prefs.destination].label
  );
  if (destProblem) return destProblem;
  if (prefs.source !== SOURCE_ADDRESS) return '';
  const origin = resolveReachAddress(settings, otherDestination(prefs.destination));
  const originLabel = origin?.label || (otherDestination(prefs.destination) === 'work' ? 'Office' : 'Home');
  return reachAddressProblemText(origin, originLabel);
}

function reminderNote(analysis) {
  if (!reach.prefs.remind || !analysis?.bestSlot) return '';
  if (!reach.settings.notificationsEnabled) return 'Reminder off: turn on desktop notifications in the dashboard.';
  const plan = planLeaveReminder({ analysis, leadMinutes: reach.settings.leaveReminderLeadMinutes });
  return plan ? `Reminder at ${formatTimeDisplay(plan.when)}.` : 'Too close to the leave time for a reminder.';
}

function renderReach() {
  const hint = reachSetupHint();
  reachCheckBtn.disabled = Boolean(hint);
  if (hint) return setReachMessage(hint);
  const { analysis } = reach;
  if (!analysis) return setReachMessage('');
  setReachMessage(reachResultText(analysis), { alert: !analysis.bestSlot, note: reminderNote(analysis) });
}

/** The saved result still applies: checked today, arrival not yet passed, same destination and source. */
function isCurrentAnalysis(analysis, prefs) {
  if (!analysis?.trip) return false;
  const today = formatLocalDateKey(new Date());
  return (
    formatLocalDateKey(new Date(analysis.checkedAtMs)) === today &&
    analysis.arriveByMs > Date.now() &&
    analysis.trip.destination === prefs.destination &&
    analysis.trip.source === prefs.source
  );
}

function dropReachResult() {
  reach.analysis = null;
  renderReach();
}

function currentLatLng() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Current location is not available in this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      (err) => reject(new Error(`Couldn't get your current location: ${err.message || 'permission denied'}.`)),
      { timeout: 10_000, maximumAge: 5 * 60_000 }
    );
  });
}

async function checkReach() {
  if (reachCheckBtn.disabled) return;
  const arriveBy = parseArriveTime(reachTime.value);
  if (!arriveBy) {
    setReachMessage('Enter an arrival time like 9:30 AM.', { alert: true });
    return;
  }
  reachTime.value = formatClockTime(arriveBy);
  reach.prefs = await saveReachPrefs({ recentTimes: rememberArriveTime(reach.prefs.recentTimes, arriveBy) });
  reachCheckBtn.disabled = true;
  reachCheckBtn.textContent = 'Checking...';
  try {
    const trip = { destination: reach.prefs.destination, arriveBy, source: reach.prefs.source };
    if (trip.source === SOURCE_CURRENT) trip.originLatLng = await currentLatLng();
    const response = await chrome.runtime.sendMessage({ type: 'RUN_REACH', trip });
    if (!response?.ok) throw new Error(response?.error || 'Check failed.');
    reach.analysis = response.analysis;
    renderReach();
  } catch (err) {
    reach.analysis = null;
    setReachMessage(err?.message || String(err), { alert: true });
  } finally {
    reachCheckBtn.disabled = Boolean(reachSetupHint());
    reachCheckBtn.textContent = REACH_CHECK_LABEL;
  }
}

async function initReach() {
  const [{ settings }, { prefs, analysis }] = await Promise.all([getState(), getReachState()]);
  Object.assign(reach, { settings, prefs, analysis: isCurrentAnalysis(analysis, prefs) ? analysis : null });
  reachRemind.checked = prefs.remind;
  fillDestinationOptions();
  fillSourceOptions();
  const lastTime = reach.analysis?.trip.arriveBy || buildTimeSuggestions({ recent: prefs.recentTimes }).find((s) => s.recent)?.hhmm;
  if (lastTime) reachTime.value = formatClockTime(lastTime);
  renderReach();
}

const timeList = attachTimeAutocomplete({
  input: reachTime,
  list: document.getElementById('reachTimeList'),
  getSuggestions: (query) => buildTimeSuggestions({ query, recent: reach.prefs?.recentTimes || [] }),
  onSelect: dropReachResult,
});
reachTime.addEventListener('input', dropReachResult);
reachTime.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.defaultPrevented) return;
  e.preventDefault();
  timeList.close();
  checkReach();
});
reachDest.addEventListener('change', async () => {
  reach.prefs = await saveReachPrefs({ destination: reachDest.value });
  fillDestinationOptions();
  fillSourceOptions();
  dropReachResult();
});
reachSource.addEventListener('change', async () => {
  reach.prefs = await saveReachPrefs({ source: reachSource.value });
  fillSourceOptions();
  dropReachResult();
});
reachRemind.addEventListener('change', async () => {
  reach.prefs = await saveReachPrefs({ remind: reachRemind.checked });
  renderReach();
});
reachCheckBtn.addEventListener('click', checkReach);

// Share panel
const shareLink = document.getElementById('shareLink');
const shareMessage = document.getElementById('shareMessage');

function setShareOpen(open) {
  sharePanel.classList.toggle('hidden', !open);
  mainContent.classList.toggle('hidden', open);
  popupFooter.classList.toggle('hidden', open);
  if (open) fillShareFields(shareLink, shareMessage);
}

document.getElementById('shareBtn').addEventListener('click', () => setShareOpen(true));
document.getElementById('shareBackBtn').addEventListener('click', () => setShareOpen(false));
bindShareActions({
  linkInput: shareLink,
  messageInput: shareMessage,
  copyLinkButton: document.getElementById('copyLinkBtn'),
  copyMessageButton: document.getElementById('copyMessageBtn'),
  whatsappButton: document.getElementById('shareWhatsappBtn'),
  emailButton: document.getElementById('shareEmailBtn'),
  openTab,
});

mountUpdateNotice(document.getElementById('updateNotice')).catch((err) => showError(err?.message || String(err)));

render().catch((err) => showError(err?.message || String(err)));
initReach().catch((err) => showError(err?.message || String(err)));
