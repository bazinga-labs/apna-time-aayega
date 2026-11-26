/**
 * Meeting conflict detection against manually entered busy times.
 */

import { buildLocalDate } from './time.js';

/**
 * Converts manual busy-time entries ({ id, summary, startHHMM, endHHMM }) into
 * absolute busy intervals on targetDate. Malformed or empty entries are skipped.
 */
export function buildManualBusyEvents(manualEvents = [], targetDate) {
  const busyEvents = [];
  for (const item of manualEvents) {
    if (!item?.startHHMM || !item?.endHHMM) continue;
    try {
      const startMs = buildLocalDate(targetDate, item.startHHMM).getTime();
      const endMs = buildLocalDate(targetDate, item.endHHMM).getTime();
      if (endMs > startMs) {
        busyEvents.push({
          id: item.id || `${startMs}-${item.summary}`,
          summary: item.summary || 'Meeting',
          startMs,
          endMs,
        });
      }
    } catch {
      // Ignore a malformed entry rather than failing the whole analysis.
    }
  }
  return busyEvents.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Checks whether a candidate commute span [departTimeMs, arriveTimeMs + buffer]
 * overlaps any busy interval [event.startMs, event.endMs].
 */
export function findSlotConflicts({
  departTimeMs,
  arriveTimeMs,
  bufferMinutes = 5,
  busyEvents = [],
}) {
  const bufferMs = Math.max(0, Number(bufferMinutes) || 0) * 60_000;
  const effectiveEndMs = arriveTimeMs + bufferMs;
  const conflicts = [];
  let totalOverlapMs = 0;

  for (const event of busyEvents) {
    const overlapStart = Math.max(departTimeMs, event.startMs);
    const overlapEnd = Math.min(effectiveEndMs, event.endMs);
    if (overlapEnd > overlapStart) {
      const overlapMinutes = Math.ceil((overlapEnd - overlapStart) / 60_000);
      totalOverlapMs += overlapEnd - overlapStart;

      let reason;
      if (departTimeMs >= event.startMs && departTimeMs < event.endMs) {
        reason = 'Departure is during meeting';
      } else if (arriveTimeMs > event.startMs) {
        reason = 'Arrives after meeting starts';
      } else {
        reason = `Violates ${Math.round(bufferMs / 60_000)}m pre-meeting buffer`;
      }

      conflicts.push({
        id: event.id,
        summary: event.summary,
        overlapMinutes,
        reason,
      });
    }
  }

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
    totalOverlapMinutes: Math.ceil(totalOverlapMs / 60_000),
  };
}
