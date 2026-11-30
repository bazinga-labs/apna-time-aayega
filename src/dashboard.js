/**
 * Settings dashboard: topbar status and analysis, collapsible sections, and the dev reload hook.
 */
import { formatDuration } from './lib/time.js';
import { seedFromWatcher, startDevReload } from './lib/devReload.js';
import { initCollapsibles } from './lib/collapsible.js';
import { initSettings } from './settings.js';

const toastBanner = document.getElementById('toastBanner');
const alarmStatusText = document.getElementById('alarmStatusText');
const targetDateModeSelect = document.getElementById('targetDateMode');
const analyzeNowBtn = document.getElementById('analyzeNowBtn');

function showToast(message, type = 'info') {
  toastBanner.textContent = message;
  toastBanner.className = `toast ${type}`;
}

function hideToast() {
  toastBanner.classList.add('hidden');
}

async function refreshAlarmStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_NEXT_ALARM' });
    alarmStatusText.textContent = res?.scheduledTime
      ? `Next automatic check: ${new Date(res.scheduledTime).toLocaleString([], {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })}`
      : 'Automatic checks are paused (no enabled travel window)';
  } catch {
    // Not running inside the extension context (for example, a plain file preview).
  }
}

function summarize(analysis) {
  const best = analysis.bestSlot;
  if (!best) return `${analysis.windowName}: no departure time could be evaluated.`;
  const day = analysis.rolledToTomorrow ? ' tomorrow' : '';
  const busy = analysis.allSlotsConflicting ? ' Every slot overlaps a busy time.' : '';
  return `${analysis.windowName}: best time to leave${day} is ${best.label} (${formatDuration(best.durationSeconds)} drive).${busy}`;
}

async function runAnalysisNow() {
  hideToast();
  analyzeNowBtn.disabled = true;
  analyzeNowBtn.textContent = 'Analyzing...';
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'RUN_ANALYSIS',
      targetDateMode: targetDateModeSelect.value,
    });
    if (!res?.ok) throw new Error(res?.error || 'Analysis failed.');
    showToast(summarize(res.analysis), 'success');
  } catch (err) {
    showToast(err?.message || String(err), 'error');
  } finally {
    analyzeNowBtn.disabled = false;
    analyzeNowBtn.textContent = 'Analyze Active Window';
  }
}

analyzeNowBtn.addEventListener('click', runAnalysisNow);

async function init() {
  // Dev only (./run_tests.sh --browser): save .test.env settings, then reload without the token.
  if (await seedFromWatcher()) {
    location.replace(`${location.pathname}${location.search}`);
    return;
  }
  initCollapsibles({
    sections: [...document.querySelectorAll('.collapsible')],
    toggleAllButton: document.getElementById('toggleAllBtn'),
  });
  await initSettings({ showToast, onChanged: refreshAlarmStatus });
  await refreshAlarmStatus();
  startDevReload();
}

init();
