/**
 * Toolbar popup: one compact row per Travel Window (check, open in Maps, last result),
 * a red banner while the API key is missing, and an inline "Share this plugin" panel.
 */
import { formatClockTime } from './lib/time.js';
import { getState } from './lib/storage.js';
import { hasWindowEndpoints, isWindowConfigured, resolveWindowEndpoints, windowLabel } from './lib/predictor.js';
import { buildMapsDirectionsUrl } from './lib/maps.js';
import { STORE_URL, buildShareMessage, mailtoUrl, whatsappUrl } from './lib/share.js';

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

// Share panel
const shareLink = document.getElementById('shareLink');
const shareMessage = document.getElementById('shareMessage');

function setShareOpen(open) {
  sharePanel.classList.toggle('hidden', !open);
  mainContent.classList.toggle('hidden', open);
  popupFooter.classList.toggle('hidden', open);
  if (open) {
    shareLink.value = STORE_URL;
    shareMessage.value = buildShareMessage();
  }
}

async function copyText(text, button) {
  const original = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => {
    button.textContent = original;
  }, 1500);
}

document.getElementById('shareBtn').addEventListener('click', () => setShareOpen(true));
document.getElementById('shareBackBtn').addEventListener('click', () => setShareOpen(false));
document.getElementById('copyLinkBtn').addEventListener('click', (e) => copyText(shareLink.value, e.currentTarget));
document.getElementById('copyMessageBtn').addEventListener('click', (e) => copyText(shareMessage.value, e.currentTarget));
document.getElementById('shareWhatsappBtn').addEventListener('click', () => openTab(whatsappUrl(shareMessage.value)));
document.getElementById('shareEmailBtn').addEventListener('click', () => openTab(mailtoUrl({ body: shareMessage.value })));

render().catch((err) => showError(err?.message || String(err)));
