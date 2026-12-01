/**
 * "Time to leave" reminder: planning when it fires and what the notification says.
 * The reminder fires a few minutes before the best departure time of a window's latest
 * analysis, and re-checks traffic first so the advice is current.
 */
import { formatDuration, formatTimeDisplay } from './time.js';

export const REMINDER_ALARM_PREFIX = 'leave-reminder:';
export const REMINDER_NOTIFICATION_PREFIX = 'commute-leave-reminder:';
export const DEFAULT_REMINDER_LEAD_MINUTES = 10;
export const MAX_REMINDER_LEAD_MINUTES = 60;

// A reminder that would fire sooner than this is skipped: the user was just told.
const MIN_REMINDER_DELAY_MS = 60_000;
// An alarm that fires later than this after the planned departure is dropped as stale.
const STALE_AFTER_DEPARTURE_MS = 15 * 60_000;

export function clampLeadMinutes(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_REMINDER_LEAD_MINUTES;
  return Math.min(MAX_REMINDER_LEAD_MINUTES, Math.max(0, n));
}

/**
 * Returns { when, departTimeMs } for the reminder of an analysis, or null when its best slot
 * is missing or the reminder time is too close or already past.
 */
export function planLeaveReminder({ analysis, leadMinutes = DEFAULT_REMINDER_LEAD_MINUTES, nowMs = Date.now() }) {
  const departTimeMs = analysis?.bestSlot?.departTimeMs;
  if (!Number.isFinite(departTimeMs)) return null;
  const when = departTimeMs - clampLeadMinutes(leadMinutes) * 60_000;
  if (when < nowMs + MIN_REMINDER_DELAY_MS) return null;
  return { when, departTimeMs };
}

/** True when the alarm fired too long after the planned departure to be useful. */
export function isReminderStale({ planned, nowMs = Date.now() }) {
  const departTimeMs = planned?.bestSlot?.departTimeMs;
  return !Number.isFinite(departTimeMs) || nowMs > departTimeMs + STALE_AFTER_DEPARTURE_MS;
}

/**
 * Builds the notification text. `planned` is the analysis the reminder was scheduled from;
 * `fresh` is the re-check made when the reminder fired, or null if that failed.
 */
export function buildReminderNotification({ windowName, planned, fresh = null, nowMs = Date.now() }) {
  const plannedSlot = planned?.bestSlot;
  const slot = fresh?.bestSlot || plannedSlot;
  if (!slot) return null;

  const minutes = Math.round((slot.departTimeMs - nowMs) / 60_000);
  const title =
    minutes <= 0
      ? `${windowName}: time to leave now`
      : `${windowName}: leave in ${minutes} min (${slot.label})`;

  const lines = [];
  if (fresh?.bestSlot && plannedSlot && fresh.bestSlot.departTimeMs !== plannedSlot.departTimeMs) {
    lines.push(`Traffic changed: best time is now ${slot.label} (was ${plannedSlot.label}).`);
  }
  if (Number.isFinite(slot.durationSeconds)) {
    const arrive = Number.isFinite(slot.arriveTimeMs) ? `, arrive ~${formatTimeDisplay(slot.arriveTimeMs)}` : '';
    lines.push(`${formatDuration(slot.durationSeconds)} drive${arrive}`);
  }
  const delayMin = Math.round((slot.trafficDelaySeconds || 0) / 60);
  if (delayMin > 0) lines.push(`+${delayMin}m traffic vs baseline`);
  if (slot.hasConflict) lines.push('Overlaps a busy time.');

  return { title, message: lines.join('\n') || 'Open the dashboard for details.' };
}
