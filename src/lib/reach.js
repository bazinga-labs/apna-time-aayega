/**
 * "Reach Home|Work today|tomorrow by <time>": finds the latest departure that still arrives on time.
 * Pure helpers for the popup (time parsing, suggestions, source options) plus the route check
 * the background runs. The Routes API takes no arrival time for driving, so departures are
 * sampled on the 15-minute grid before the arrival time.
 */
import {
  buildLocalDate,
  DEPARTURE_INTERVAL_MINUTES,
  formatClockTime,
  formatDuration,
  formatTimeDisplay,
  resolveTargetDate,
} from './time.js';
import { buildWaypoint, computeTrafficRoute } from './routes.js';
import { guardRouteFetcher } from './quota.js';
import { CHART_MAX_POINTS, chartPoint, sampleLeaveTimes } from './histogram.js';

export const REACH_ALARM = 'reach-reminder';
export const MAX_RECENT_TIMES = 5;
export const SOURCE_CURRENT = 'current';
export const SOURCE_ADDRESS = 'address';

export const REACH_DESTINATIONS = {
  home: { label: 'Home', addressId: 'addr-home', labelPattern: /home/i },
  work: { label: 'Work', addressId: 'addr-work', labelPattern: /work|office/i },
};

export const REACH_DAYS = {
  today: { label: 'today' },
  tomorrow: { label: 'tomorrow' },
};

/** Today unless the trip or prefs explicitly say tomorrow. */
export function normalizeReachDay(day) {
  return day === 'tomorrow' ? 'tomorrow' : 'today';
}

export function reachDayOptions() {
  return Object.entries(REACH_DAYS).map(([value, spec]) => ({ value, label: spec.label, issue: null }));
}

const MAX_SAMPLED_DEPARTURES = 8;
// A slot this close to now is treated as "leave now"; the Routes API rejects past times.
const FUTURE_THRESHOLD_MS = 90_000;
// An earlier departure is only worth mentioning when it saves at least this much driving.
const MIN_SAVING_SECONDS = 5 * 60;

export function otherDestination(destination) {
  return destination === 'home' ? 'work' : 'home';
}

/** Address Book entry for Home or Work: the default entry, else the first label that matches. */
export function resolveReachAddress(settings, destination) {
  const spec = REACH_DESTINATIONS[destination];
  if (!spec) return null;
  const saved = settings?.savedAddresses || [];
  return saved.find((a) => a.id === spec.addressId) || saved.find((a) => spec.labelPattern.test(a.label)) || null;
}

/**
 * Why a saved address cannot be routed to.
 * 'missing' — nothing was entered.
 * 'invalid' — something was entered, but it is not a place: no place id, no coordinates,
 * and the text is too short or has no letters to be an address.
 * null — usable (a place id, coordinates, or a plausible address string).
 */
export function reachAddressIssue(entry) {
  if (!entry) return 'missing';
  if (String(entry.placeId || '').trim()) return null;
  const { latitude, longitude } = entry.latLng || {};
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) return null;
  const address = String(entry.address || '').trim();
  if (!address) return entry.latLng ? 'invalid' : 'missing';
  if (address.length < 5 || !/[a-z]/i.test(address)) return 'invalid';
  return null;
}

/** Option text with a flag suffix when the address is missing or invalid. */
export function flaggedAddressLabel(label, issue) {
  if (issue === 'missing') return `${label} — no address`;
  if (issue === 'invalid') return `${label} — invalid address`;
  return label;
}

/** Sentence for the popup and for a rejected check; '' when the address is usable. */
export function reachAddressProblemText(entry, label) {
  const issue = reachAddressIssue(entry);
  if (!issue) return '';
  const name = label || entry?.label || 'this';
  if (issue === 'invalid') return `Your ${name} address looks invalid. Update it in the dashboard.`;
  return `Add your ${name} address in the dashboard.`;
}

function addressChoice(label, entry) {
  const issue = reachAddressIssue(entry);
  return { label: flaggedAddressLabel(label, issue), issue };
}

/** Reach dropdown: Home and Work, flagged when that address is missing or invalid. */
export function reachDestinationOptions(settings) {
  return Object.entries(REACH_DESTINATIONS).map(([value, spec]) => ({
    value,
    ...addressChoice(spec.label, resolveReachAddress(settings, value)),
  }));
}

/**
 * Source choices for a destination: Current Location, or the other end of the commute
 * (Office when going Home, Home when going to Work). The address choice is flagged
 * when that address is missing or invalid.
 */
export function reachSourceOptions(settings, destination) {
  const other = otherDestination(destination);
  const entry = resolveReachAddress(settings, other);
  const fallback = other === 'work' ? 'Office' : 'Home';
  return [
    { value: SOURCE_CURRENT, label: 'Current Location', issue: null },
    { value: SOURCE_ADDRESS, ...addressChoice(entry?.label || fallback, entry) },
  ];
}

/**
 * Parses what the user typed into "HH:MM" (24 h), or returns null.
 * Accepts "9", "9:30", "930", "9.30", "9:30 am", "9pm", "17:45".
 */
export function parseArriveTime(text) {
  const raw = String(text ?? '').trim().toLowerCase().replace(/\s+/g, '');
  const match = /^(\d{1,2})(?:[:.]?(\d{2}))?([ap])?\.?(?:m\.?)?$/.exec(raw);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3];
  if (minutes > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (meridiem === 'p' ? 12 : 0);
  } else if (hours > 23) {
    return null;
  }
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Puts a just-used time first, without duplicates, keeping at most MAX_RECENT_TIMES. */
export function rememberArriveTime(recent, hhmm) {
  return [hhmm, ...(recent || []).filter((t) => t !== hhmm)].slice(0, MAX_RECENT_TIMES);
}

function compact(text) {
  return String(text).toLowerCase().replace(/[\s.:]/g, '');
}

function matchesQuery(hhmm, label, query) {
  const q = compact(query);
  if (!q) return true;
  return compact(label).startsWith(q) || compact(hhmm).startsWith(q) || parseArriveTime(query) === hhmm;
}

/**
 * Arrival-time suggestions: recent times first, then every 15 minutes. For today, only times
 * later than now, from the next quarter hour to 11:45 PM. For tomorrow, the whole day.
 * Filtered by what was typed.
 */
export function buildTimeSuggestions({
  query = '',
  recent = [],
  now = new Date(),
  day = 'today',
  intervalMinutes = DEPARTURE_INTERVAL_MINUTES,
}) {
  const forTomorrow = normalizeReachDay(day) === 'tomorrow';
  const isLater = (hhmm) => forTomorrow || buildLocalDate(now, hhmm).getTime() > now.getTime();
  const seen = new Set();
  const out = [];
  const add = (hhmm, isRecent) => {
    if (seen.has(hhmm) || !isLater(hhmm)) return;
    const label = formatClockTime(hhmm);
    if (!matchesQuery(hhmm, label, query)) return;
    seen.add(hhmm);
    out.push({ hhmm, label, recent: isRecent });
  };

  for (const hhmm of recent) {
    if (parseArriveTime(hhmm) === hhmm) add(hhmm, true);
  }
  const startMinute = forTomorrow
    ? 0
    : Math.floor((now.getHours() * 60 + now.getMinutes()) / intervalMinutes + 1) * intervalMinutes;
  for (let m = startMinute; m < 24 * 60; m += intervalMinutes) {
    add(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, false);
  }
  return out;
}

/**
 * Departure times (ms) on the clock's 15-minute grid worth checking for an arrival time,
 * given a rough drive estimate. Covers 0.6x to 1.5x the estimate (plus 30 minutes of slack),
 * keeps the latest MAX_SAMPLED_DEPARTURES and drops any that are not safely in the future.
 */
export function reachDepartureTimes({
  arriveByMs,
  estimateSeconds,
  nowMs,
  intervalMinutes = DEPARTURE_INTERVAL_MINUTES,
}) {
  const stepMs = intervalMinutes * 60_000;
  const latest = arriveByMs - estimateSeconds * 600;
  const earliest = arriveByMs - estimateSeconds * 1500 - 30 * 60_000;
  const times = [];
  for (let t = Math.floor(latest / stepMs) * stepMs; t >= earliest && times.length < MAX_SAMPLED_DEPARTURES; t -= stepMs) {
    if (t > nowMs + FUTURE_THRESHOLD_MS) times.unshift(t);
  }
  return times;
}

function resolveOrigin(settings, trip) {
  if (trip.source === SOURCE_CURRENT) {
    const { latitude, longitude } = trip.originLatLng || {};
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw new Error('Current location is unavailable.');
    }
    return { label: 'Current location', address: '', placeId: '', latLng: { latitude, longitude } };
  }
  return resolveReachAddress(settings, otherDestination(trip.destination));
}

function toSlot(departTimeMs, route, isNow) {
  const arriveTimeMs = departTimeMs + route.durationSeconds * 1000;
  return {
    label: formatTimeDisplay(departTimeMs),
    departTimeMs,
    isNow,
    durationSeconds: route.durationSeconds,
    staticDurationSeconds: route.staticDurationSeconds ?? null,
    trafficDelaySeconds: route.trafficDelaySeconds,
    routeDescription: route.routeDescription,
    arriveTimeMs,
    arriveLabel: formatTimeDisplay(arriveTimeMs),
  };
}

/**
 * Checks a trip { destination, day: "today"|"tomorrow", arriveBy: "HH:MM", source, originLatLng }.
 * bestSlot is the latest departure that arrives by arriveBy (possibly "now" for today); null when
 * even leaving now is late. fastestSlot is the on-time departure with the shortest drive.
 */
export async function evaluateReachTrip({ settings, trip, now = new Date(), routeFetcher = computeTrafficRoute }) {
  const destSpec = REACH_DESTINATIONS[trip?.destination];
  if (!destSpec) throw new Error('Choose Home or Work.');
  const day = normalizeReachDay(trip?.day);
  const arriveBy = parseArriveTime(trip.arriveBy);
  if (!arriveBy) throw new Error('Enter an arrival time like 9:30 AM.');
  const { targetDate } = resolveTargetDate({ targetDateMode: day, now });
  const arriveByMs = buildLocalDate(targetDate, arriveBy).getTime();
  if (arriveByMs <= now.getTime()) throw new Error(`${formatClockTime(arriveBy)} has already passed ${day}.`);

  const destEntry = resolveReachAddress(settings, trip.destination);
  const originEntry = resolveOrigin(settings, trip);
  const destProblem = reachAddressProblemText(destEntry, destSpec.label);
  if (destProblem) throw new Error(destProblem);
  const originProblem = reachAddressProblemText(originEntry, originEntry?.label || 'starting');
  if (originProblem) throw new Error(originProblem);
  if (!settings.googleMapsApiKey) throw new Error('Add your Google Maps API key in the dashboard.');

  const waypoint = (entry) =>
    buildWaypoint({ address: entry.address || '', placeId: entry.placeId || '', latLng: entry.latLng || null });
  const routeOptions = {
    apiKey: settings.googleMapsApiKey,
    originWaypoint: waypoint(originEntry),
    destinationWaypoint: waypoint(destEntry),
    routingPreference: settings.routingPreference || 'TRAFFIC_AWARE_OPTIMAL',
    avoidTolls: settings.avoidTolls,
    avoidHighways: settings.avoidHighways,
    avoidFerries: settings.avoidFerries,
  };

  const nowMs = now.getTime();
  const fetchRoute = guardRouteFetcher(routeFetcher);
  const nowRoute = await fetchRoute({ ...routeOptions, departureTimeIso: null });
  const estimateSeconds = nowRoute.durationSeconds;
  const departures = reachDepartureTimes({ arriveByMs, estimateSeconds, nowMs });
  // Today: chart from now through arrival, and "leave now" can be the answer.
  // Tomorrow: sample the morning window before arrival; leaving now would arrive today.
  const forTomorrow = day === 'tomorrow';
  const windowStartMs = arriveByMs - estimateSeconds * 1500 - 30 * 60_000;
  const sampleTimes = sampleLeaveTimes({
    fromMs: forTomorrow ? Math.max(nowMs + FUTURE_THRESHOLD_MS, windowStartMs) : nowMs + FUTURE_THRESHOLD_MS,
    endMs: arriveByMs,
    required: departures,
    maxPoints: forTomorrow ? CHART_MAX_POINTS : CHART_MAX_POINTS - 1,
  });
  const sampled = [];
  for (const t of sampleTimes) {
    sampled.push(toSlot(t, await fetchRoute({ ...routeOptions, departureTimeIso: new Date(t).toISOString() }), false));
  }
  const nowSlot = toSlot(nowMs, nowRoute, true);
  const slots = forTomorrow ? sampled : [nowSlot, ...sampled];
  const onTime = slots.filter((s) => s.arriveTimeMs <= arriveByMs);
  const bestSlot = onTime.length ? onTime.reduce((a, b) => (b.departTimeMs > a.departTimeMs ? b : a)) : null;
  const fastestSlot = onTime.length
    ? onTime.reduce((a, b) => (b.durationSeconds < a.durationSeconds ? b : a))
    : null;

  return {
    windowName: `${originEntry.label || 'Start'} → ${destSpec.label}`,
    trip: { ...trip, arriveBy, day },
    arriveByMs,
    arriveByLabel: formatClockTime(arriveBy),
    checkedAtMs: nowMs,
    nowDurationSeconds: nowRoute.durationSeconds,
    nowArriveTimeMs: nowSlot.arriveTimeMs,
    slots,
    chart: slots.map((slot) => chartPoint(slot.departTimeMs, slot, slot.isNow)),
    bestSlot,
    fastestSlot,
  };
}

/** One-line popup summary of a reach check. */
export function reachResultText(analysis) {
  const best = analysis?.bestSlot;
  if (!best) {
    const lateMin = Math.max(1, Math.round((analysis.nowArriveTimeMs - analysis.arriveByMs) / 60_000));
    return `Leaving now arrives ~${formatTimeDisplay(analysis.nowArriveTimeMs)}, ${lateMin} min late.`;
  }
  const drive = `${formatDuration(best.durationSeconds)} drive, arrive ~${best.arriveLabel}`;
  const head = best.isNow ? `Leave now: ${drive}.` : `Leave by ${best.label}: ${drive}.`;
  const fastest = analysis.fastestSlot;
  if (fastest && !fastest.isNow && best.durationSeconds - fastest.durationSeconds >= MIN_SAVING_SECONDS) {
    return `${head} Shortest drive: leave ${fastest.label} (${formatDuration(fastest.durationSeconds)}).`;
  }
  return head;
}
