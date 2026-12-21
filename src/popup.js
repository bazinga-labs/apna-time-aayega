/**
 * Toolbar popup: a Reach slate and one slate per Travel Window, each with Check, Maps, the
 * live commute, the best leave time, and colored 15-minute options. A red banner while the API key is missing, an update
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
  reachDayOptions,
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
import { chartPointsFromAnalysis, commuteChartModel } from './lib/histogram.js';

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

const CHECK_LABEL = 'Check';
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

function nowStat(analysis) {
  const mins = analysis?.nowDurationSeconds;
  const time = Number.isFinite(mins) ? `${Math.round(mins / 60)} min` : '--';
  return `Commute time Now: ${time}`;
}

function bestStat(analysis) {
  if (!analysis?.bestSlot) return 'Best time to leave: --';
  const day = analysis.rolledToTomorrow ? ' tomorrow' : '';
  return `Best time to leave: ${analysis.bestSlot.label}${day}`;
}

/** Up to eight future leave times, four per column, keeping the end of the window. */
function slatePoints(analysis) {
  const points = chartPointsFromAnalysis(analysis)
    .filter((point) => !point.isNow && Number.isFinite(point.durationSeconds))
    .sort((a, b) => a.departTimeMs - b.departTimeMs);
  return points.length <= 8 ? points : points.slice(-8);
}

function appendSlots(root, analysis) {
  root.querySelectorAll('.slot-line').forEach((el) => el.remove());
  const model = commuteChartModel(slatePoints(analysis), {
    bestDepartTimeMs: analysis?.bestSlot?.departTimeMs ?? null,
  });
  model.bars.forEach((bar, index) => {
    const line = document.createElement('div');
    line.className = `slot-line${bar.isBest ? ' is-best' : ''}`;
    line.style.gridColumn = String(index < 4 ? 2 : 3);
    line.style.gridRow = String((index % 4) + 1);
    line.title = bar.title;
    const dot = document.createElement('i');
    dot.className = `slot-dot band-${bar.band}`;
    const dur = document.createElement('span');
    dur.className = 'slot-dur';
    dur.textContent = `${bar.minutes}m`;
    const when = document.createElement('span');
    when.className = 'slot-when';
    when.textContent = bar.leave;
    line.append(dot, dur, when);
    root.append(line);
  });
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

  const body = document.createElement('div');
  body.className = 'window-body';
  check.classList.add('win-check');
  maps.classList.add('win-maps');
  body.append(check, maps);

  if (!configured) {
    const note = document.createElement('p');
    note.className = 'window-result win-note';
    note.textContent = hasKey
      ? 'Add origin and destination addresses in the dashboard'
      : 'Add your Google Maps API key in the dashboard';
    body.append(note);
  } else {
    const now = document.createElement('p');
    now.className = 'window-stat win-now';
    now.textContent = nowStat(analysis);
    const best = document.createElement('p');
    best.className = 'window-stat window-result win-best';
    best.textContent = bestStat(analysis);
    body.append(now, best);
    appendSlots(body, analysis);
  }

  li.append(head, body);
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

// Reach Home|Work today|tomorrow by <time> from <source>
const reachDest = document.getElementById('reachDest');
const reachDay = document.getElementById('reachDay');
const reachTime = document.getElementById('reachTime');
const reachSource = document.getElementById('reachSource');
const reachCheckBtn = document.getElementById('reachCheckBtn');
const reachMapsBtn = document.getElementById('reachMapsBtn');
const reachRemind = document.getElementById('reachRemind');
const reachResult = document.getElementById('reachResult');
const reachBody = document.getElementById('reachBody');
const reachNow = document.getElementById('reachNow');
const reachBest = document.getElementById('reachBest');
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

function fillDayOptions() {
  fillSelect(reachDay, reachDayOptions(), reach.prefs.day);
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

function reachMapsUrl() {
  const { settings, prefs, analysis } = reach;
  if (!settings || !prefs) return null;
  const dest = resolveReachAddress(settings, prefs.destination);
  const origin =
    prefs.source === SOURCE_CURRENT
      ? analysis?.trip?.originLatLng
        ? { address: '', latLng: analysis.trip.originLatLng }
        : null
      : resolveReachAddress(settings, otherDestination(prefs.destination));
  return buildMapsDirectionsUrl(origin, dest);
}

function renderReach() {
  const hint = reachSetupHint();
  const checking = reachCheckBtn.textContent === 'Checking...';
  reachCheckBtn.disabled = checking || Boolean(hint);
  const mapsUrl = hint ? null : reachMapsUrl();
  reachMapsBtn.disabled = !mapsUrl;
  reachMapsBtn.dataset.mapsUrl = mapsUrl || '';
  reachBody.querySelectorAll('.slot-line').forEach((el) => el.remove());
  if (hint) {
    reachNow.textContent = nowStat(null);
    reachBest.textContent = bestStat(null);
    return setReachMessage(hint);
  }
  const { analysis } = reach;
  reachNow.textContent = nowStat(analysis);
  reachBest.textContent = bestStat(analysis);
  if (!analysis) return setReachMessage('');
  appendSlots(reachBody, analysis);
  if (!analysis.bestSlot) return setReachMessage(reachResultText(analysis), { alert: true });
  setReachMessage(reminderNote(analysis));
}

/** The saved result still applies: checked today, arrival not yet passed, same destination, day, and source. */
function isCurrentAnalysis(analysis, prefs) {
  if (!analysis?.trip) return false;
  const today = formatLocalDateKey(new Date());
  return (
    formatLocalDateKey(new Date(analysis.checkedAtMs)) === today &&
    analysis.arriveByMs > Date.now() &&
    analysis.trip.destination === prefs.destination &&
    (analysis.trip.day || 'today') === prefs.day &&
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
    const trip = {
      destination: reach.prefs.destination,
      day: reach.prefs.day,
      arriveBy,
      source: reach.prefs.source,
    };
    if (trip.source === SOURCE_CURRENT) trip.originLatLng = await currentLatLng();
    const response = await chrome.runtime.sendMessage({ type: 'RUN_REACH', trip });
    if (!response?.ok) throw new Error(response?.error || 'Check failed.');
    reach.analysis = response.analysis;
    renderReach();
  } catch (err) {
    reach.analysis = null;
    renderReach();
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
  fillDayOptions();
  fillSourceOptions();
  const lastTime =
    reach.analysis?.trip.arriveBy ||
    buildTimeSuggestions({ recent: prefs.recentTimes, day: prefs.day }).find((s) => s.recent)?.hhmm;
  if (lastTime) reachTime.value = formatClockTime(lastTime);
  renderReach();
}

const timeList = attachTimeAutocomplete({
  input: reachTime,
  list: document.getElementById('reachTimeList'),
  getSuggestions: (query) =>
    buildTimeSuggestions({ query, recent: reach.prefs?.recentTimes || [], day: reach.prefs?.day }),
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
reachDay.addEventListener('change', async () => {
  reach.prefs = { ...reach.prefs, day: reachDay.value };
  timeList.close();
  dropReachResult();
  reach.prefs = await saveReachPrefs({ day: reachDay.value });
  fillDayOptions();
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
reachMapsBtn.addEventListener('click', () => {
  if (reachMapsBtn.dataset.mapsUrl) openTab(reachMapsBtn.dataset.mapsUrl);
});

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
