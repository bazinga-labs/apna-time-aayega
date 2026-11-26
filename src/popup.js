/**
 * Toolbar popup: one row per Travel Window with a "Check My Commute" button and its last result.
 */
import { formatClockTime } from './lib/time.js';
import { getState } from './lib/storage.js';
import { isWindowConfigured, windowLabel } from './lib/predictor.js';

const DAY_NAMES = ['Su', 'M', 'T', 'W', 'Th', 'F', 'Sa'];
const WEEKDAYS = [1, 2, 3, 4, 5];

const subtitle = document.getElementById('subtitle');
const windowList = document.getElementById('windowList');
const emptyState = document.getElementById('emptyState');
const errorBanner = document.getElementById('errorBanner');

function openDashboard() {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/dashboard.html') });
}

document.getElementById('openDashboardBtn').addEventListener('click', openDashboard);
document.getElementById('dashboardLinkBtn').addEventListener('click', openDashboard);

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

function buildRow(win, name, analysis, configured) {
  const li = document.createElement('li');
  li.className = `window-row${win.enabled ? '' : ' is-off'}`;

  const head = document.createElement('div');
  head.className = 'window-head';
  const title = document.createElement('div');
  title.className = 'window-name';
  title.textContent = name;
  const meta = document.createElement('div');
  meta.className = 'window-meta';
  meta.textContent = `${daysLabel(win.days)} • ${formatClockTime(win.windowStart)}–${formatClockTime(win.windowEnd)}${win.enabled ? '' : ' • off'}`;
  head.append(title, meta);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-primary btn-sm';
  button.textContent = 'Check My Commute';
  button.dataset.windowId = win.id;
  button.disabled = !configured;

  const result = document.createElement('p');
  result.className = 'window-result';
  result.textContent = configured ? resultText(analysis) : 'Add origin and destination addresses in the dashboard';

  li.append(head, button, result);
  return li;
}

async function render() {
  const { settings, analysesByWindow } = await getState();
  const windows = [...settings.travelWindows].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  subtitle.textContent = windows.length === 1 ? '1 travel window' : `${windows.length} travel windows`;
  windowList.innerHTML = '';
  emptyState.classList.toggle('hidden', windows.length > 0);

  for (const win of windows) {
    windowList.appendChild(
      buildRow(
        win,
        windowLabel(settings, win),
        analysesByWindow[win.id] || null,
        isWindowConfigured(settings, win)
      )
    );
  }
}

windowList.addEventListener('click', async (e) => {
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
    button.textContent = 'Check My Commute';
  }
});

render().catch((err) => showError(err?.message || String(err)));
