/**
 * Time helpers: departure slots, target-date resolution, formatting, and the daily check alarm.
 */

export const DEPARTURE_INTERVAL_MINUTES = 15;
// The daily check for a Travel Window runs this many minutes before the window opens.
const CHECK_LEAD_MINUTES = 30;

function parseTimeHHMM(hhmm) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!match) {
    throw new Error(`Invalid HH:MM time string: "${hhmm}"`);
  }
  return {
    hours: Number(match[1]),
    minutes: Number(match[2]),
  };
}

export function buildLocalDate(baseDate, hhmm) {
  const { hours, minutes } = parseTimeHHMM(hhmm);
  const d = new Date(baseDate.getTime());
  d.setHours(hours, minutes, 0, 0);
  return d;
}

export function formatLocalDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatHHMM(date) {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

export function formatTimeDisplay(dateOrMs) {
  const d = dateOrMs instanceof Date ? dateOrMs : new Date(dateOrMs);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * Formats an HH:MM string for display, for example "08:30" as "8:30 AM".
 */
export function formatClockTime(hhmm) {
  return formatTimeDisplay(buildLocalDate(new Date(), hhmm));
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--';
  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins === 0 ? `${hrs} hr` : `${hrs} hr ${mins} min`;
}

/**
 * Returns the HH:MM time at which the daily check for a window starting at windowStart runs.
 */
export function checkTimeFor(windowStart) {
  const [h, m] = String(windowStart).split(':').map(Number);
  const total = Math.max(0, h * 60 + m - CHECK_LEAD_MINUTES);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Resolves which calendar date should be evaluated for the commute window.
 * 'tomorrow' and 'today' are explicit. 'auto' picks today unless windowEnd has already passed.
 */
export function resolveTargetDate({ windowEnd, targetDateMode = 'auto', now = new Date() }) {
  const today = new Date(now.getTime());
  today.setHours(0, 0, 0, 0);

  if (targetDateMode === 'tomorrow') {
    const tomorrow = new Date(today.getTime());
    tomorrow.setDate(tomorrow.getDate() + 1);
    return { targetDate: tomorrow, rolledToTomorrow: true };
  }

  if (targetDateMode === 'today') {
    return { targetDate: today, rolledToTomorrow: false };
  }

  const endToday = buildLocalDate(today, windowEnd);
  if (now.getTime() > endToday.getTime()) {
    const tomorrow = new Date(today.getTime());
    tomorrow.setDate(tomorrow.getDate() + 1);
    return { targetDate: tomorrow, rolledToTomorrow: true };
  }

  return { targetDate: today, rolledToTomorrow: false };
}

/**
 * Generates candidate departure slots between windowStart and windowEnd (inclusive).
 * A slot is "future" when it is later than `now` plus a 90 s buffer, so the Routes API
 * never receives a departure time that is already in the past.
 */
export function generateDepartureSlots({
  targetDate,
  windowStart,
  windowEnd,
  intervalMinutes = DEPARTURE_INTERVAL_MINUTES,
  now = new Date(),
}) {
  const start = buildLocalDate(targetDate, windowStart);
  const end = buildLocalDate(targetDate, windowEnd);

  if (end.getTime() < start.getTime()) {
    throw new Error('Window end time must be after window start time.');
  }

  const stepMs = Math.max(5, Number(intervalMinutes) || DEPARTURE_INTERVAL_MINUTES) * 60_000;
  const futureThresholdMs = now.getTime() + 90_000;
  const slots = [];

  for (let t = start.getTime(); t <= end.getTime(); t += stepMs) {
    const departDate = new Date(t);
    const isFuture = t > futureThresholdMs;
    const isCurrentWindowNow = !isFuture && Math.abs(t - now.getTime()) <= stepMs;
    slots.push({
      slotKey: formatHHMM(departDate),
      label: formatTimeDisplay(departDate),
      departTimeMs: t,
      departIso: departDate.toISOString(),
      isFuture,
      useImmediateNow: !isFuture && isCurrentWindowNow,
    });
  }

  return slots;
}

/**
 * Computes the next epoch timestamp (ms) for a daily check at checkTime on activeDays.
 */
export function getNextDailyAlarmMs({ checkTime = '08:00', activeDays = [1, 2, 3, 4, 5], now = new Date() }) {
  const allowedDays = Array.isArray(activeDays) && activeDays.length > 0 ? new Set(activeDays) : new Set([0, 1, 2, 3, 4, 5, 6]);
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = new Date(now.getTime());
    candidate.setDate(candidate.getDate() + offset);
    const dated = buildLocalDate(candidate, checkTime);
    if (dated.getTime() <= now.getTime() + 5_000) {
      continue;
    }
    if (allowedDays.has(dated.getDay())) {
      return dated.getTime();
    }
  }
  // Fallback: 24 hours from now
  return now.getTime() + 24 * 60 * 60 * 1000;
}
