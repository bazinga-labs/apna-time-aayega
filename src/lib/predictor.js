/**
 * Commute Window predictor:
 * - Looks up the live "now" drive time and a Routes API drive time for every departure slot
 * - Flags slots that collide with manual busy times (including the pre-meeting buffer)
 * - Recommends the fastest conflict-free departure, or the least-conflicting one as a fallback
 */

import {
  DEPARTURE_INTERVAL_MINUTES,
  formatLocalDateKey,
  formatTimeDisplay,
  generateDepartureSlots,
  resolveTargetDate,
} from './time.js';
import { buildWaypoint, computeTrafficRoute } from './routes.js';
import { guardRouteFetcher, isQuotaError } from './quota.js';
import { buildManualBusyEvents, findSlotConflicts } from './conflicts.js';

const MAX_CONCURRENT_ROUTE_CALLS = 3;

/**
 * Runs an async mapper over items with at most `limit` calls in flight.
 */
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const current = next;
      next += 1;
      results[current] = await fn(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export function findTravelWindow(settings, windowId) {
  return (settings?.travelWindows || []).find((w) => w.id === windowId) || null;
}

/**
 * Returns the Travel Window the topbar "Analyze" button uses by default.
 */
export function getActiveWindow(settings) {
  const windows = settings?.travelWindows || [];
  return windows.find((w) => w.id === settings?.activeWindowId) || windows[0] || null;
}

/**
 * Resolves a window's origin and destination entries in the Address Book.
 */
export function resolveWindowEndpoints(settings, travelWindow) {
  const saved = settings?.savedAddresses || [];
  return {
    originEntry: saved.find((a) => a.id === travelWindow?.originAddressId) || null,
    destEntry: saved.find((a) => a.id === travelWindow?.destinationAddressId) || null,
  };
}

/**
 * Display name for a window, built from its endpoint labels: "Home → Office".
 */
export function windowLabel(settings, travelWindow) {
  const { originEntry, destEntry } = resolveWindowEndpoints(settings, travelWindow);
  if (originEntry?.label && destEntry?.label) return `${originEntry.label} → ${destEntry.label}`;
  return 'Commute';
}

/**
 * True when both endpoints have an address or coordinates (the API key is not checked).
 */
export function hasWindowEndpoints(settings, travelWindow) {
  if (!travelWindow) return false;
  const { originEntry, destEntry } = resolveWindowEndpoints(settings, travelWindow);
  const usable = (entry) => Boolean(entry?.address || entry?.latLng);
  return usable(originEntry) && usable(destEntry);
}

/**
 * True when an API key is set and both endpoints have an address or coordinates.
 */
export function isWindowConfigured(settings, travelWindow) {
  if (!settings?.googleMapsApiKey) return false;
  return hasWindowEndpoints(settings, travelWindow);
}

/**
 * Evaluates every departure slot in a Travel Window, plus the live "now" drive time.
 */
export async function evaluateCommuteWindow({
  settings,
  travelWindow,
  targetDateMode = 'auto',
  includeNowCheck = true,
  now = new Date(),
  routeFetcher = computeTrafficRoute,
}) {
  if (!travelWindow) throw new Error('No travel window to evaluate.');

  const { windowStart, windowEnd } = travelWindow;
  const { originEntry, destEntry } = resolveWindowEndpoints(settings, travelWindow);
  const originAddress = originEntry?.address || '';
  const destinationAddress = destEntry?.address || '';

  const routeOptions = {
    apiKey: settings.googleMapsApiKey,
    originAddress,
    destinationAddress,
    originWaypoint: buildWaypoint({
      address: originAddress,
      placeId: originEntry?.placeId || '',
      latLng: originEntry?.latLng || null,
    }),
    destinationWaypoint: buildWaypoint({
      address: destinationAddress,
      placeId: destEntry?.placeId || '',
      latLng: destEntry?.latLng || null,
    }),
    routingPreference: settings.routingPreference || 'TRAFFIC_AWARE_OPTIMAL',
    avoidTolls: settings.avoidTolls,
    avoidHighways: settings.avoidHighways,
    avoidFerries: settings.avoidFerries,
  };

  const { targetDate, rolledToTomorrow } = resolveTargetDate({ windowEnd, targetDateMode, now });
  const busyEvents = buildManualBusyEvents(settings.manualEvents, targetDate);
  const slots = generateDepartureSlots({
    targetDate,
    windowStart,
    windowEnd,
    intervalMinutes: DEPARTURE_INTERVAL_MINUTES,
    now,
  });

  // A quota failure stops the rest of this check. Other failures of the live "now" call
  // are dropped, so a slot scan can still recommend a departure.
  const fetchRoute = guardRouteFetcher(routeFetcher);
  const nowRoutePromise = includeNowCheck
    ? fetchRoute({ ...routeOptions, departureTimeIso: null }).catch((err) => {
        if (isQuotaError(err)) throw err;
        return null;
      })
    : Promise.resolve(null);

  const evaluatedSlotsPromise = mapWithConcurrency(slots, MAX_CONCURRENT_ROUTE_CALLS, async (slot) => {
    if (!slot.isFuture && !slot.useImmediateNow) {
      return { ...slot, durationSeconds: null, hasConflict: false, totalOverlapMinutes: 0 };
    }

    const route = await fetchRoute({
      ...routeOptions,
      departureTimeIso: slot.isFuture ? slot.departIso : null,
    });
    const arriveTimeMs = slot.departTimeMs + route.durationSeconds * 1000;
    const conflictCheck = findSlotConflicts({
      departTimeMs: slot.departTimeMs,
      arriveTimeMs,
      bufferMinutes: settings.meetingBufferMinutes ?? 5,
      busyEvents,
    });

    return {
      ...slot,
      durationSeconds: route.durationSeconds,
      trafficDelaySeconds: route.trafficDelaySeconds,
      routeDescription: route.routeDescription,
      arriveTimeMs,
      arriveLabel: formatTimeDisplay(arriveTimeMs),
      hasConflict: conflictCheck.hasConflict,
      totalOverlapMinutes: conflictCheck.totalOverlapMinutes,
    };
  });

  const [nowRoute, evaluatedSlots] = await Promise.all([nowRoutePromise, evaluatedSlotsPromise]);

  const activeSlots = evaluatedSlots.filter((s) => s.durationSeconds !== null);
  const clearSlots = activeSlots.filter((s) => !s.hasConflict);

  const byDuration = (a, b) => a.durationSeconds - b.durationSeconds || a.departTimeMs - b.departTimeMs;
  const bestSlot =
    [...clearSlots].sort(byDuration)[0] ||
    [...activeSlots].sort((a, b) => a.totalOverlapMinutes - b.totalOverlapMinutes || byDuration(a, b))[0] ||
    null;

  return {
    windowId: travelWindow.id,
    windowName: windowLabel(settings, travelWindow),
    targetDateKey: formatLocalDateKey(targetDate),
    rolledToTomorrow,
    nowDurationSeconds: nowRoute?.durationSeconds ?? null,
    slots: evaluatedSlots,
    bestSlot,
    allSlotsConflicting: activeSlots.length > 0 && clearSlots.length === 0,
  };
}
