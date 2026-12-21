/**
 * chrome.storage.local access: settings, the Address Book, Travel Windows, and the latest
 * analysis per window. Every read passes through normalizeSettings, which also migrates
 * entries saved by earlier versions.
 */

const STORAGE_KEYS = {
  SETTINGS: 'commuteSettings',
  LATEST_ANALYSIS: 'latestAnalysis',
  ANALYSES_BY_WINDOW: 'analysesByWindow',
  REACH_PREFS: 'reachPrefs',
  REACH_ANALYSIS: 'reachAnalysis',
};

export const REACH_PREFS_KEY = STORAGE_KEYS.REACH_PREFS;

// Keys written by earlier versions that nothing reads any more.
export const LEGACY_STORAGE_KEYS = ['trafficHistory'];

const DEFAULT_ADDRESS_BOOK = [
  { id: 'addr-home', label: 'Home', address: '', placeId: '', latLng: null, source: 'default' },
  { id: 'addr-work', label: 'Office', address: '', placeId: '', latLng: null, source: 'default' },
];

const DEFAULT_TRAVEL_WINDOWS = [
  {
    id: 'win-morning',
    days: [1, 2, 3, 4, 5],
    windowStart: '08:30',
    windowEnd: '10:00',
    originAddressId: 'addr-home',
    destinationAddressId: 'addr-work',
    enabled: true,
  },
  {
    id: 'win-evening',
    days: [1, 2, 3, 4, 5],
    windowStart: '17:00',
    windowEnd: '18:30',
    originAddressId: 'addr-work',
    destinationAddressId: 'addr-home',
    enabled: true,
  },
];

export const DEFAULT_SETTINGS = {
  googleMapsApiKey: '',
  manualEvents: [], // [{ id, summary, startHHMM, endHHMM }]: busy times checked for conflicts
  savedAddresses: DEFAULT_ADDRESS_BOOK, // [{ id, label, address, placeId, latLng, source }]
  travelWindows: DEFAULT_TRAVEL_WINDOWS, // [{ id, days, windowStart, windowEnd, originAddressId, destinationAddressId, enabled }]
  activeWindowId: 'win-morning',
  meetingBufferMinutes: 5,
  routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
  avoidTolls: false,
  avoidHighways: false,
  avoidFerries: false,
  notificationsEnabled: true,
  leaveReminderEnabled: true, // "time to leave" notification before the best departure time
  leaveReminderLeadMinutes: 10, // how many minutes before it fires, 0 to 60
};

function normalizeAddress(entry) {
  return {
    id: entry.id,
    // Earlier versions kept a separate shortname; the label is now the display name.
    label: String(entry.shortname || entry.label || '').trim(),
    address: String(entry.address || '').trim(),
    placeId: entry.placeId || '',
    latLng: entry.latLng || null,
    source: entry.source || 'manual',
  };
}

function normalizeWindow(entry) {
  return {
    id: entry.id,
    days: Array.isArray(entry.days) ? entry.days : [],
    windowStart: entry.windowStart,
    windowEnd: entry.windowEnd,
    originAddressId: entry.originAddressId || '',
    destinationAddressId: entry.destinationAddressId || '',
    enabled: entry.enabled !== false,
  };
}

function nonEmptyArray(value, fallback) {
  return Array.isArray(value) && value.length > 0 ? value : fallback;
}

/**
 * Returns settings with only the known keys, the Address Book and Travel Windows in
 * canonical shape, and defaults for anything missing.
 */
export function normalizeSettings(raw = {}) {
  const input = raw || {};
  const known = Object.fromEntries(
    Object.keys(DEFAULT_SETTINGS)
      .filter((key) => key in input)
      .map((key) => [key, input[key]])
  );
  return {
    ...DEFAULT_SETTINGS,
    ...known,
    savedAddresses: nonEmptyArray(input.savedAddresses, DEFAULT_ADDRESS_BOOK).map(normalizeAddress),
    travelWindows: nonEmptyArray(input.travelWindows, DEFAULT_TRAVEL_WINDOWS).map(normalizeWindow),
  };
}

export async function getSettings() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return normalizeSettings(res[STORAGE_KEYS.SETTINGS]);
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const next = normalizeSettings({ ...current, ...partial });
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function getState() {
  const res = await chrome.storage.local.get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.LATEST_ANALYSIS,
    STORAGE_KEYS.ANALYSES_BY_WINDOW,
  ]);
  return {
    settings: normalizeSettings(res[STORAGE_KEYS.SETTINGS]),
    latestAnalysis: res[STORAGE_KEYS.LATEST_ANALYSIS] || null,
    analysesByWindow: res[STORAGE_KEYS.ANALYSES_BY_WINDOW] || {},
  };
}

export function normalizeReachPrefs(raw = {}) {
  const input = raw || {};
  return {
    destination: input.destination === 'home' ? 'home' : 'work',
    day: input.day === 'tomorrow' ? 'tomorrow' : 'today',
    // 'current' location, or 'address': the other end of the commute.
    source: input.source === 'current' ? 'current' : 'address',
    remind: input.remind === true,
    // "HH:MM", most recent first.
    recentTimes: Array.isArray(input.recentTimes) ? input.recentTimes.filter((t) => typeof t === 'string') : [],
  };
}

/** The popup's "Reach ... by" form values and the latest reach check, if any. */
export async function getReachState() {
  const res = await chrome.storage.local.get([STORAGE_KEYS.REACH_PREFS, STORAGE_KEYS.REACH_ANALYSIS]);
  return {
    prefs: normalizeReachPrefs(res[STORAGE_KEYS.REACH_PREFS]),
    analysis: res[STORAGE_KEYS.REACH_ANALYSIS] || null,
  };
}

export async function saveReachPrefs(partial) {
  const { prefs } = await getReachState();
  const next = normalizeReachPrefs({ ...prefs, ...partial });
  await chrome.storage.local.set({ [STORAGE_KEYS.REACH_PREFS]: next });
  return next;
}

export async function saveReachAnalysis(analysis) {
  await chrome.storage.local.set({ [STORAGE_KEYS.REACH_ANALYSIS]: analysis });
}

export async function saveWindowAnalysis(windowId, analysis) {
  const res = await chrome.storage.local.get(STORAGE_KEYS.ANALYSES_BY_WINDOW);
  const byWindow = { ...(res[STORAGE_KEYS.ANALYSES_BY_WINDOW] || {}), [windowId]: analysis };
  await chrome.storage.local.set({
    [STORAGE_KEYS.LATEST_ANALYSIS]: analysis,
    [STORAGE_KEYS.ANALYSES_BY_WINDOW]: byWindow,
  });
  return byWindow;
}
