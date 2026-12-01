/**
 * Settings sections: API key, Address Book, Travel Windows, Preferences, and busy times.
 * Address and window rows each have their own Edit / Save, and a row is written to storage
 * only when it is saved.
 */
import { checkTimeFor, formatClockTime } from './lib/time.js';
import { getSettings, saveSettings } from './lib/storage.js';
import { attachAddressAutocomplete } from './lib/autocomplete.js';
import { mergeSavedAddresses, parseImportedSavedPlaces } from './lib/savedPlaces.js';
import { windowLabel } from './lib/predictor.js';
import { clampLeadMinutes } from './lib/reminder.js';

// Day numbers follow Date.getDay(): Sunday is 0.
const DAY_BUTTONS = [
  { day: 1, label: 'M', name: 'Monday' },
  { day: 2, label: 'T', name: 'Tuesday' },
  { day: 3, label: 'W', name: 'Wednesday' },
  { day: 4, label: 'Th', name: 'Thursday' },
  { day: 5, label: 'F', name: 'Friday' },
  { day: 6, label: 'Sa', name: 'Saturday' },
  { day: 0, label: 'Su', name: 'Sunday' },
];

const $ = (id) => document.getElementById(id);

let showToast = () => {};
let onChanged = () => {};
let settings = null;
let addressDrafts = [];
let windowDrafts = [];

function escapeAttr(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

// Drafts carry UI state (editing, isNew) next to the stored fields.
const toDraft = (entry, isNew = false) => ({ ...entry, editing: isNew, isNew });
const toStored = ({ editing, isNew, ...entry }) => entry;
const savedAddresses = () => settings.savedAddresses;

function reportError(err) {
  showToast(err?.message || String(err), 'error');
}

// ---------- Persistence ----------

async function persistAddresses(message) {
  settings = await saveSettings({ savedAddresses: addressDrafts.filter((d) => !d.isNew).map(toStored) });
  renderAddresses();
  renderWindows();
  onChanged();
  if (message) showToast(message, 'success');
}

async function persistWindows(message) {
  settings = await saveSettings({ travelWindows: windowDrafts.filter((d) => !d.isNew).map(toStored) });
  await chrome.runtime.sendMessage({ type: 'RESCHEDULE_ALARM' });
  renderWindows();
  onChanged();
  if (message) showToast(message, 'success');
}

// ---------- Address Book ----------

function renderAddresses() {
  const list = $('addressRows');
  list.innerHTML = '';
  if (addressDrafts.length === 0) {
    list.innerHTML = '<li class="empty-muted">No addresses yet. Add Home and Office to start.</li>';
    return;
  }

  for (const draft of addressDrafts) {
    const li = document.createElement('li');
    li.className = 'row addr-row';
    li.dataset.id = draft.id;
    const disabled = draft.editing ? '' : 'disabled';
    li.innerHTML = `
      <input data-role="label" class="addr-label" type="text" placeholder="Label, e.g. Home" value="${escapeAttr(draft.label)}" ${disabled} />
      <div class="autocomplete-wrap grow">
        <input data-role="address" type="text" placeholder="Search for an address or place" autocomplete="off" value="${escapeAttr(draft.address)}" ${disabled} />
        <div class="autocomplete-list hidden"></div>
      </div>
      <div class="row-actions">
        ${
          draft.editing
            ? '<button type="button" data-action="save-address" class="btn btn-sm btn-primary">Save</button>'
            : '<button type="button" data-action="edit-address" class="btn btn-sm btn-secondary">Edit</button>'
        }
        <button type="button" data-action="remove-address" class="btn btn-sm btn-secondary">Remove</button>
      </div>`;
    list.appendChild(li);

    if (draft.editing) {
      attachAddressAutocomplete({
        input: li.querySelector('[data-role="address"]'),
        list: li.querySelector('.autocomplete-list'),
        getApiKey: () => $('googleMapsApiKey').value.trim(),
        onSelect: (prediction) => {
          draft.placeId = prediction.placeId;
          draft.latLng = null;
        },
        onManualEdit: () => {
          draft.placeId = '';
          draft.latLng = null;
        },
      });
    }
  }
}

function saveAddress(draft, li) {
  const label = li.querySelector('[data-role="label"]').value.trim();
  const address = li.querySelector('[data-role="address"]').value.trim();
  if (!label || !address) {
    showToast('An address needs a label and a location.', 'error');
    return;
  }
  Object.assign(draft, { label, address, editing: false, isNew: false });
  persistAddresses(`Saved ${label}.`).catch(reportError);
}

async function removeAddress(draft) {
  addressDrafts = addressDrafts.filter((d) => d.id !== draft.id);
  if (draft.isNew) {
    renderAddresses();
    return;
  }
  const inUse = settings.travelWindows.some(
    (w) => w.originAddressId === draft.id || w.destinationAddressId === draft.id
  );
  await persistAddresses(
    inUse
      ? `Removed ${draft.label}. Windows that used it need a new origin or destination.`
      : `Removed ${draft.label}.`
  );
}

async function importTakeout(file) {
  const imported = parseImportedSavedPlaces(await file.text());
  settings = await saveSettings({ savedAddresses: mergeSavedAddresses(savedAddresses(), imported) });
  addressDrafts = settings.savedAddresses.map((a) => toDraft(a));
  renderAddresses();
  renderWindows();
  onChanged();
  showToast(`Imported ${imported.length} place(s).`, 'success');
}

// ---------- Travel Windows ----------

function addressOptions(selectedId) {
  if (savedAddresses().length === 0) return '<option value="">Add an address first</option>';
  return savedAddresses()
    .map(
      (a) =>
        `<option value="${escapeAttr(a.id)}" ${a.id === selectedId ? 'selected' : ''}>${escapeAttr(a.label)}</option>`
    )
    .join('');
}

function renderWindows() {
  const list = $('windowRows');
  list.innerHTML = '';
  if (windowDrafts.length === 0) {
    list.innerHTML = '<li class="empty-muted">No travel windows. Add one below.</li>';
    return;
  }

  for (const draft of windowDrafts) {
    const li = document.createElement('li');
    li.className = 'row window-row';
    li.dataset.id = draft.id;
    const disabled = draft.editing ? '' : 'disabled';
    const dayButtons = DAY_BUTTONS.map(
      (d) =>
        `<button type="button" data-day="${d.day}" aria-pressed="${draft.days.includes(d.day)}" title="${d.name}" ${disabled}>${d.label}</button>`
    ).join('');
    const name = draft.isNew ? 'New travel window' : windowLabel(settings, draft);
    li.innerHTML = `
      <div class="row-fields window-fields">
        <div class="day-toggles">${dayButtons}</div>
        <input data-role="start" type="time" value="${escapeAttr(draft.windowStart)}" ${disabled} />
        <select data-role="origin" ${disabled}>${addressOptions(draft.originAddressId)}</select>
        <span class="arrow" aria-hidden="true">&rarr;</span>
        <input data-role="end" type="time" value="${escapeAttr(draft.windowEnd)}" ${disabled} />
        <select data-role="destination" ${disabled}>${addressOptions(draft.destinationAddressId)}</select>
        <label class="inline-check"><input data-role="enabled" type="checkbox" ${draft.enabled ? 'checked' : ''} ${disabled} /> On</label>
      </div>
      <div class="row-actions">
        <span class="muted">${escapeAttr(name)}</span>
        ${
          draft.editing
            ? '<button type="button" data-action="save-window" class="btn btn-sm btn-primary">Save</button>'
            : '<button type="button" data-action="edit-window" class="btn btn-sm btn-secondary">Edit</button>'
        }
        <button type="button" data-action="remove-window" class="btn btn-sm btn-secondary">Remove</button>
      </div>`;
    list.appendChild(li);
  }
}

function saveWindow(draft, li) {
  const days = [...li.querySelectorAll('[data-day]')]
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => Number(b.dataset.day));
  const windowStart = li.querySelector('[data-role="start"]').value;
  const windowEnd = li.querySelector('[data-role="end"]').value;
  const originAddressId = li.querySelector('[data-role="origin"]').value;
  const destinationAddressId = li.querySelector('[data-role="destination"]').value;
  const enabled = li.querySelector('[data-role="enabled"]').checked;

  if (days.length === 0) {
    showToast('Pick at least one day.', 'error');
    return;
  }
  if (!windowStart || !windowEnd || windowEnd <= windowStart) {
    showToast('Window end must be after window start.', 'error');
    return;
  }
  const known = (id) => savedAddresses().some((a) => a.id === id);
  if (!known(originAddressId) || !known(destinationAddressId)) {
    showToast('Add origin and destination addresses first.', 'error');
    return;
  }

  Object.assign(draft, {
    days,
    windowStart,
    windowEnd,
    originAddressId,
    destinationAddressId,
    enabled,
    editing: false,
    isNew: false,
  });
  persistWindows(`Saved ${windowLabel(settings, draft)} (daily check at ${formatClockTime(checkTimeFor(windowStart))}).`).catch(
    reportError
  );
}

async function removeWindow(draft) {
  if (!draft.isNew && settings.travelWindows.length <= 1) {
    showToast('Keep at least one travel window.', 'error');
    return;
  }
  windowDrafts = windowDrafts.filter((d) => d.id !== draft.id);
  if (draft.isNew) {
    renderWindows();
    return;
  }
  await persistWindows(`Removed ${windowLabel(settings, draft)}.`);
}

// ---------- Busy times ----------

function renderBusyTimes() {
  const list = $('manualEventsList');
  list.innerHTML = '';
  if (settings.manualEvents.length === 0) {
    list.innerHTML = '<li class="empty-muted">No busy times.</li>';
    return;
  }
  for (const evt of settings.manualEvents) {
    const li = document.createElement('li');
    li.innerHTML = `<span>${escapeAttr(formatClockTime(evt.startHHMM))} – ${escapeAttr(
      formatClockTime(evt.endHHMM)
    )}  ${escapeAttr(evt.summary)}</span> <button type="button" class="btn btn-sm btn-secondary" data-remove-event="${escapeAttr(
      evt.id
    )}">Remove</button>`;
    list.appendChild(li);
  }
}

// ---------- Event wiring ----------

function bindEvents() {
  $('addressRows').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const draft = addressDrafts.find((d) => d.id === btn.closest('li[data-id]').dataset.id);
    if (!draft) return;
    if (btn.dataset.action === 'edit-address') {
      draft.editing = true;
      renderAddresses();
    } else if (btn.dataset.action === 'save-address') {
      saveAddress(draft, btn.closest('li[data-id]'));
    } else if (btn.dataset.action === 'remove-address') {
      removeAddress(draft).catch(reportError);
    }
  });

  $('addAddressBtn').addEventListener('click', () => {
    addressDrafts.push(
      toDraft({ id: `addr-${Date.now()}`, label: '', address: '', placeId: '', latLng: null, source: 'manual' }, true)
    );
    renderAddresses();
  });

  $('takeoutFileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) importTakeout(file).catch(reportError);
  });

  $('windowRows').addEventListener('click', (e) => {
    const dayBtn = e.target.closest('button[data-day]');
    if (dayBtn) {
      if (!dayBtn.disabled) {
        dayBtn.setAttribute('aria-pressed', String(dayBtn.getAttribute('aria-pressed') !== 'true'));
      }
      return;
    }
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const li = btn.closest('li[data-id]');
    const draft = windowDrafts.find((w) => w.id === li.dataset.id);
    if (!draft) return;
    if (btn.dataset.action === 'edit-window') {
      draft.editing = true;
      renderWindows();
    } else if (btn.dataset.action === 'save-window') {
      saveWindow(draft, li);
    } else if (btn.dataset.action === 'remove-window') {
      removeWindow(draft).catch(reportError);
    }
  });

  $('addWindowBtn').addEventListener('click', () => {
    const addresses = savedAddresses();
    windowDrafts.push(
      toDraft(
        {
          id: `win-${Date.now()}`,
          days: [1, 2, 3, 4, 5],
          windowStart: '08:30',
          windowEnd: '10:00',
          originAddressId: addresses[0]?.id || '',
          destinationAddressId: addresses[1]?.id || addresses[0]?.id || '',
          enabled: true,
        },
        true
      )
    );
    renderWindows();
  });

  $('saveApiKeyBtn').addEventListener('click', async () => {
    try {
      settings = await saveSettings({ googleMapsApiKey: $('googleMapsApiKey').value.trim() });
      showToast('API key saved.', 'success');
      onChanged();
    } catch (err) {
      reportError(err);
    }
  });

  $('addManualEventBtn').addEventListener('click', async () => {
    const summary = $('manualSummary').value.trim() || 'Busy';
    const startHHMM = $('manualStart').value;
    const endHHMM = $('manualEnd').value;
    if (!startHHMM || !endHHMM || endHHMM <= startHHMM) {
      showToast('Busy time end must be after its start.', 'error');
      return;
    }
    const id = `busy-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    settings = await saveSettings({
      manualEvents: [...settings.manualEvents, { id, summary, startHHMM, endHHMM }],
    });
    $('manualSummary').value = '';
    renderBusyTimes();
    onChanged();
  });

  $('manualEventsList').addEventListener('click', async (e) => {
    const id = e.target.closest('[data-remove-event]')?.dataset.removeEvent;
    if (!id) return;
    settings = await saveSettings({ manualEvents: settings.manualEvents.filter((ev) => ev.id !== id) });
    renderBusyTimes();
    onChanged();
  });

  $('savePreferencesBtn').addEventListener('click', async () => {
    try {
      settings = await saveSettings({
        routingPreference: $('routingPreference').value,
        avoidTolls: $('avoidTolls').checked,
        avoidHighways: $('avoidHighways').checked,
        avoidFerries: $('avoidFerries').checked,
        meetingBufferMinutes: Number($('meetingBufferMinutes').value) || 0,
        notificationsEnabled: $('notificationsEnabled').checked,
        leaveReminderEnabled: $('leaveReminderEnabled').checked,
        leaveReminderLeadMinutes: clampLeadMinutes($('leaveReminderLeadMinutes').value),
      });
      showToast('Preferences saved.', 'success');
      onChanged();
    } catch (err) {
      reportError(err);
    }
  });
}

export async function initSettings(options) {
  showToast = options.showToast;
  onChanged = options.onChanged;
  settings = await getSettings();
  addressDrafts = settings.savedAddresses.map((a) => toDraft(a));
  windowDrafts = settings.travelWindows.map((w) => toDraft(w));

  $('googleMapsApiKey').value = settings.googleMapsApiKey;
  $('routingPreference').value = settings.routingPreference;
  $('avoidTolls').checked = settings.avoidTolls;
  $('avoidHighways').checked = settings.avoidHighways;
  $('avoidFerries').checked = settings.avoidFerries;
  $('meetingBufferMinutes').value = String(settings.meetingBufferMinutes);
  $('notificationsEnabled').checked = settings.notificationsEnabled;
  $('leaveReminderEnabled').checked = settings.leaveReminderEnabled;
  $('leaveReminderLeadMinutes').value = String(settings.leaveReminderLeadMinutes);

  bindEvents();
  renderAddresses();
  renderWindows();
  renderBusyTimes();
}
