#!/usr/bin/env node
/**
 * Loads extension settings from a `.test.env` file in the repo root.
 *
 *   npm run dev            seeds the dev profile with these settings at launch
 *   npm run env:check      prints the settings that would be loaded (API key masked)
 *
 * The file is plain KEY=value lines. See `.test.env.example` for every key and its format.
 * `#` starts a comment only at the beginning of a line, so addresses may contain "#".
 * Empty values are ignored and fall back to the extension's defaults.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/lib/storage.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TEST_ENV_PATH = join(ROOT, '.test.env');

const TRAFFIC_MODELS = ['TRAFFIC_AWARE_OPTIMAL', 'TRAFFIC_AWARE'];
const DAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** Parses KEY=value lines into an object. Surrounding single or double quotes are removed. */
export function parseEnv(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (/^(['"]).*\1$/.test(value) && value.length >= 2) value = value.slice(1, -1);
    out[match[1]] = value;
  }
  return out;
}

function toBool(value, key, errors) {
  const v = value.toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(v)) return true;
  if (['false', '0', 'no', 'off'].includes(v)) return false;
  errors.push(`${key}: expected true or false, got "${value}"`);
  return undefined;
}

/** "Mon,Tue", "1-5" style lists, "weekdays", "weekends" or "daily" to an array of day numbers (0 = Sunday). */
export function parseDays(value, key = 'days', errors = []) {
  const v = value.trim().toLowerCase();
  if (v === 'weekdays') return [1, 2, 3, 4, 5];
  if (v === 'weekends') return [6, 0];
  if (v === 'daily' || v === 'everyday' || v === 'every day') return [0, 1, 2, 3, 4, 5, 6];
  const days = [];
  for (const part of v.split(/[\s,]+/).filter(Boolean)) {
    const n = /^[0-6]$/.test(part) ? Number(part) : DAY_INDEX[part.slice(0, 3)];
    if (n === undefined) {
      errors.push(`${key}: unknown day "${part}"`);
      continue;
    }
    if (!days.includes(n)) days.push(n);
  }
  if (days.length === 0 && errors.length === 0) errors.push(`${key}: no days given`);
  return days;
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** "Standup@09:00-09:30; Review@14:00-15:00" to manual busy times. */
export function parseBusyTimes(value, errors = []) {
  return value
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, i) => {
      const match = /^(.*?)\s*@\s*(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(part);
      if (!match || !TIME_RE.test(match[2]) || !TIME_RE.test(match[3]) || toMinutes(match[3]) <= toMinutes(match[2])) {
        errors.push(`BUSY_TIMES: "${part}" should look like Summary@HH:MM-HH:MM with the end after the start`);
        return null;
      }
      return { id: `busy-${i + 1}`, summary: match[1] || 'Busy', startHHMM: match[2], endHHMM: match[3] };
    })
    .filter(Boolean);
}

/**
 * Turns parsed env values into extension settings (the shape stored in chrome.storage.local).
 * Throws one Error listing every problem found.
 */
export function buildSettings(env) {
  const errors = [];
  const get = (key) => (env[key] ?? '').trim();
  const patch = {};

  if (get('GOOGLE_MAPS_API_KEY')) patch.googleMapsApiKey = get('GOOGLE_MAPS_API_KEY');

  patch.savedAddresses = [
    { id: 'addr-home', label: get('HOME_LABEL') || 'Home', address: get('HOME_ADDRESS'), placeId: '', latLng: null, source: 'default' },
    { id: 'addr-work', label: get('WORK_LABEL') || 'Office', address: get('WORK_ADDRESS'), placeId: '', latLng: null, source: 'default' },
  ];
  const endpointId = { home: 'addr-home', work: 'addr-work' };

  const windowNumbers = [
    ...new Set(Object.keys(env).map((k) => /^WINDOW_(\d+)_/.exec(k)?.[1]).filter(Boolean).map(Number)),
  ].sort((a, b) => a - b);
  const windows = [];
  for (const n of windowNumbers) {
    const key = (field) => `WINDOW_${n}_${field}`;
    if (!get(key('START')) && !get(key('END'))) continue; // an unused, blank slot
    const start = get(key('START'));
    const end = get(key('END'));
    if (!TIME_RE.test(start)) errors.push(`${key('START')}: expected HH:MM, got "${start}"`);
    if (!TIME_RE.test(end)) errors.push(`${key('END')}: expected HH:MM, got "${end}"`);
    if (TIME_RE.test(start) && TIME_RE.test(end) && toMinutes(end) <= toMinutes(start)) {
      errors.push(`${key('END')}: must be after ${key('START')}`);
    }
    const from = (get(key('FROM')) || (n % 2 === 1 ? 'home' : 'work')).toLowerCase();
    const to = (get(key('TO')) || (n % 2 === 1 ? 'work' : 'home')).toLowerCase();
    for (const [field, v] of [['FROM', from], ['TO', to]]) {
      if (!endpointId[v]) errors.push(`${key(field)}: expected home or work, got "${v}"`);
    }
    const days = get(key('DAYS')) ? parseDays(get(key('DAYS')), key('DAYS'), errors) : [1, 2, 3, 4, 5];
    const enabled = get(key('ENABLED')) ? toBool(get(key('ENABLED')), key('ENABLED'), errors) : true;
    windows.push({
      id: `win-${n}`,
      days,
      windowStart: start,
      windowEnd: end,
      originAddressId: endpointId[from],
      destinationAddressId: endpointId[to],
      enabled,
    });
  }
  if (windows.length > 0) patch.travelWindows = windows;

  if (get('ACTIVE_WINDOW')) {
    const id = `win-${Number(get('ACTIVE_WINDOW'))}`;
    if (!windows.some((w) => w.id === id)) errors.push(`ACTIVE_WINDOW: no WINDOW_${get('ACTIVE_WINDOW')}_* is defined`);
    else patch.activeWindowId = id;
  } else if (windows.length > 0) {
    patch.activeWindowId = windows[0].id;
  }

  if (get('TRAFFIC_MODEL')) {
    if (TRAFFIC_MODELS.includes(get('TRAFFIC_MODEL'))) patch.routingPreference = get('TRAFFIC_MODEL');
    else errors.push(`TRAFFIC_MODEL: expected ${TRAFFIC_MODELS.join(' or ')}, got "${get('TRAFFIC_MODEL')}"`);
  }

  if (get('MEETING_BUFFER_MINUTES')) {
    const n = Number(get('MEETING_BUFFER_MINUTES'));
    if (Number.isInteger(n) && n >= 0 && n <= 60) patch.meetingBufferMinutes = n;
    else errors.push(`MEETING_BUFFER_MINUTES: expected a whole number from 0 to 60, got "${get('MEETING_BUFFER_MINUTES')}"`);
  }

  if (get('LEAVE_REMINDER_LEAD_MINUTES')) {
    const n = Number(get('LEAVE_REMINDER_LEAD_MINUTES'));
    if (Number.isInteger(n) && n >= 0 && n <= 60) patch.leaveReminderLeadMinutes = n;
    else errors.push(`LEAVE_REMINDER_LEAD_MINUTES: expected a whole number from 0 to 60, got "${get('LEAVE_REMINDER_LEAD_MINUTES')}"`);
  }

  for (const [envKey, settingKey] of [
    ['AVOID_TOLLS', 'avoidTolls'],
    ['AVOID_HIGHWAYS', 'avoidHighways'],
    ['AVOID_FERRIES', 'avoidFerries'],
    ['NOTIFICATIONS_ENABLED', 'notificationsEnabled'],
    ['LEAVE_REMINDER_ENABLED', 'leaveReminderEnabled'],
  ]) {
    if (!get(envKey)) continue;
    const parsed = toBool(get(envKey), envKey, errors);
    if (parsed !== undefined) patch[settingKey] = parsed;
  }

  if (get('BUSY_TIMES')) patch.manualEvents = parseBusyTimes(get('BUSY_TIMES'), errors);

  if (errors.length > 0) throw new Error(`Invalid .test.env:\n  - ${errors.join('\n  - ')}`);
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...patch });
}

/** Reads `.test.env` and returns settings, or null when the file does not exist. */
export function loadTestEnv(path = TEST_ENV_PATH) {
  if (!existsSync(path)) return null;
  return buildSettings(parseEnv(readFileSync(path, 'utf8')));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const settings = loadTestEnv();
    if (!settings) {
      console.error('No .test.env found. Copy .test.env.example to .test.env and fill it in.');
      process.exit(1);
    }
    const masked = settings.googleMapsApiKey
      ? `${settings.googleMapsApiKey.slice(0, 4)}…(${settings.googleMapsApiKey.length} chars)`
      : '';
    console.log(JSON.stringify({ ...settings, googleMapsApiKey: masked }, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
