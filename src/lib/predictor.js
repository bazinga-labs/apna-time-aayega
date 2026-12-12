/**
 * Commute Window predictor:
 * - Looks up the live "now" drive time and a Routes API drive time for every departure slot
 * - Flags slots that collide with manual busy times (including the pre-meeting buffer)
 * - Recommends the fastest conflict-free departure, or the least-conflicting one as a fallback
 * - Builds a leave-time chart from now through the end of today's window
 */

import {
  DEPARTURE_INTERVAL_MINUTES,
  buildLocalDate,
  formatLocalDateKey,
  formatTimeDisplay,
  generateDepartureSlots,
  resolveTargetDate,
} from './time.js';
import { buildWaypoint, computeTrafficRoute } from './routes.js';
import { guardRouteFetcher, isQuotaError } from './quota.js';
import { buildManualBusyEvents, findSlotConflicts } from './conflicts.js';
import { CHART_MAX_POINTS, chartPoint, sampleLeaveTimes } from './histogram.js';

const MAX_CONCURRENT_ROUTE_CALLS = 3;
const FUTURE_THRESHOLD_MS = 90_000;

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

  const windowEndMs = buildLocalDate(targetDate, windowEnd).getTime();
  const sameDay = formatLocalDateKey(targetDate) === formatLocalDateKey(now);
  const requiredTimes = slots.filter((slot) => slot.isFuture).map((slot) => slot.departTimeMs);
  const chartBudget = CHART_MAX_POINTS - (includeNowCheck && sameDay ? 1 : 0);
  const fillerTimes = sameDay
    ? sampleLeaveTimes({
        fromMs: now.getTime() + FUTURE_THRESHOLD_MS,
        endMs: windowEndMs,
        required: requiredTimes,
        maxPoints: Math.max(chartBudget, requiredTimes.length),
      }).filter((t) => !requiredTimes.includes(t))
    : [];

  // One pool, so a quota failure stops the rest of this check. Other failures of the
  // live "now" call are dropped, and a slot scan can still recommend a departure.
  const fetchRoute = guardRouteFetcher(routeFetcher);
  const jobs = [];
  if (includeNowCheck) jobs.push({ type: 'now' });
  for (const slot of slots) jobs.push({ type: 'slot', slot });
  for (const departTimeMs of fillerTimes) jobs.push({ type: 'filler', departTimeMs });

  const results = await mapWithConcurrency(jobs, MAX_CONCURRENT_ROUTE_CALLS, async (job) => {
    if (job.type === 'now') {
      try {
        return { type: 'now', route: await fetchRoute({ ...routeOptions, departureTimeIso: null }) };
      } catch (err) {
        if (isQuotaError(err)) throw err;
        return { type: 'now', route: null };
      }
    }
    if (job.type === 'filler') {
      const route = await fetchRoute({
        ...routeOptions,
        departureTimeIso: new Date(job.departTimeMs).toISOString(),
      });
      return { type: 'filler', point: chartPoint(job.departTimeMs, route, false) };
    }

    const slot = job.slot;
    if (!slot.isFuture && !slot.useImmediateNow) {
      return {
        type: 'slot',
        slot: { ...slot, durationSeconds: null, staticDurationSeconds: null, hasConflict: false, totalOverlapMinutes: 0 },
      };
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
      type: 'slot',
      slot: {
        ...slot,
        durationSeconds: route.durationSeconds,
        staticDurationSeconds: route.staticDurationSeconds ?? null,
        trafficDelaySeconds: route.trafficDelaySeconds,
        routeDescription: route.routeDescription,
        arriveTimeMs,
        arriveLabel: formatTimeDisplay(arriveTimeMs),
        hasConflict: conflictCheck.hasConflict,
        totalOverlapMinutes: conflictCheck.totalOverlapMinutes,
      },
    };
  });

  const nowRoute = results.find((result) => result.type === 'now')?.route ?? null;
  const evaluatedSlots = results.filter((result) => result.type === 'slot').map((result) => result.slot);
  const fillerPoints = results.filter((result) => result.type === 'filler').map((result) => result.point);

  const activeSlots = evaluatedSlots.filter((s) => s.durationSeconds !== null);
  const clearSlots = activeSlots.filter((s) => !s.hasConflict);

  const byDuration = (a, b) => a.durationSeconds - b.durationSeconds || a.departTimeMs - b.departTimeMs;
  const bestSlot =
    [...clearSlots].sort(byDuration)[0] ||
    [...activeSlots].sort((a, b) => a.totalOverlapMinutes - b.totalOverlapMinutes || byDuration(a, b))[0] ||
    null;

  const chart = [];
  if (sameDay && nowRoute) chart.push(chartPoint(now.getTime(), nowRoute, true));
  for (const point of fillerPoints) {
    if (Number.isFinite(point.durationSeconds)) chart.push(point);
  }
  for (const slot of evaluatedSlots) {
    if (!Number.isFinite(slot.durationSeconds)) continue;
    if (sameDay && nowRoute && Math.abs(slot.departTimeMs - now.getTime()) <= FUTURE_THRESHOLD_MS) continue;
    chart.push(chartPoint(slot.departTimeMs, slot, false));
  }
  chart.sort((a, b) => a.departTimeMs - b.departTimeMs);

  return {
    windowId: travelWindow.id,
    windowName: windowLabel(settings, travelWindow),
    targetDateKey: formatLocalDateKey(targetDate),
    rolledToTomorrow,
    nowDurationSeconds: nowRoute?.durationSeconds ?? null,
    nowStaticDurationSeconds: nowRoute?.staticDurationSeconds ?? null,
    slots: evaluatedSlots,
    chart,
    bestSlot,
    allSlotsConflicting: activeSlots.length > 0 && clearSlots.length === 0,
  };
}
