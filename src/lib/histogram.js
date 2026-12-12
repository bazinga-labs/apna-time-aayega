/**
 * Leave-time chart: commute duration from now through the end of a window.
 * Bar color compares Google's traffic-aware duration with staticDuration,
 * the usual drive time with no traffic.
 */

import { DEPARTURE_INTERVAL_MINUTES, formatTimeDisplay } from './time.js';

export const CHART_MAX_POINTS = 16;

const BANDS = [
  { id: 'usual', maxRatio: 1.1 },
  { id: 'slower', maxRatio: 1.4 },
  { id: 'heavy', maxRatio: 1.8 },
  { id: 'jammed', maxRatio: Infinity },
];

export const TRAFFIC_BANDS = [
  { id: 'usual', label: 'Usual' },
  { id: 'slower', label: 'Slower' },
  { id: 'heavy', label: 'Heavy' },
  { id: 'jammed', label: 'Jammed' },
];

function uniqueSorted(times) {
  return [...new Set(times)].sort((a, b) => a - b);
}

function nearestGap(t, times) {
  let gap = Infinity;
  for (const u of times) gap = Math.min(gap, Math.abs(u - t));
  return gap;
}

/**
 * Departure instants after `fromMs` through `endMs`.
 * Every `required` time in range is kept, even when that is more than `maxPoints`,
 * so a travel window's 15-minute grid is never thinned out.
 * Spare room is filled with quarter-hour times in the largest gaps. That covers
 * "leave now" through the end of a long window without a route call every 15 minutes.
 */
export function sampleLeaveTimes({
  fromMs,
  endMs,
  required = [],
  maxPoints = CHART_MAX_POINTS,
  intervalMinutes = DEPARTURE_INTERVAL_MINUTES,
}) {
  if (!(endMs > fromMs)) return [];
  const step = Math.max(1, intervalMinutes) * 60_000;
  const minGap = step / 2;
  const kept = uniqueSorted(required.filter((t) => t > fromMs && t <= endMs));
  if (kept.length >= maxPoints) return kept;

  const grid = [];
  for (let t = Math.ceil((fromMs + 1) / step) * step; t <= endMs; t += step) grid.push(t);
  const last = grid[grid.length - 1];
  if (last == null || endMs - last > minGap) grid.push(endMs);

  while (kept.length < maxPoints) {
    const anchors = kept.length ? kept : [fromMs, endMs];
    let best = null;
    let bestGap = minGap;
    for (const candidate of grid) {
      if (kept.includes(candidate)) continue;
      const gap = nearestGap(candidate, anchors);
      if (gap > bestGap) {
        bestGap = gap;
        best = candidate;
      }
    }
    if (best == null) break;
    kept.push(best);
    kept.sort((a, b) => a - b);
  }
  return kept;
}

/** usual / slower / heavy / jammed, from duration ÷ Google's no-traffic duration. */
export function trafficBand(durationSeconds, staticDurationSeconds) {
  if (!Number.isFinite(durationSeconds) || !Number.isFinite(staticDurationSeconds) || staticDurationSeconds <= 0) {
    return 'unknown';
  }
  const ratio = durationSeconds / staticDurationSeconds;
  return BANDS.find((band) => ratio <= band.maxRatio).id;
}

export function chartPoint(departTimeMs, route, isNow = false) {
  const staticDurationSeconds = Number.isFinite(route?.staticDurationSeconds) ? route.staticDurationSeconds : null;
  return {
    departTimeMs,
    isNow: Boolean(isNow),
    durationSeconds: route?.durationSeconds,
    staticDurationSeconds,
  };
}

/** Chart points from a stored analysis, including checks saved before `chart` existed. */
export function chartPointsFromAnalysis(analysis) {
  if (!analysis) return [];
  if (Array.isArray(analysis.chart) && analysis.chart.length) {
    return analysis.chart.filter((p) => Number.isFinite(p.durationSeconds));
  }
  const points = [];
  if (Number.isFinite(analysis.nowDurationSeconds)) {
    const delay = Number.isFinite(analysis.nowTrafficDelaySeconds) ? analysis.nowTrafficDelaySeconds : null;
    points.push({
      departTimeMs: analysis.checkedAtMs || 0,
      isNow: true,
      durationSeconds: analysis.nowDurationSeconds,
      staticDurationSeconds:
        analysis.nowStaticDurationSeconds ??
        (delay == null ? null : Math.max(0, analysis.nowDurationSeconds - delay)),
    });
  }
  for (const slot of analysis.slots || []) {
    if (!Number.isFinite(slot.durationSeconds)) continue;
    if (slot.isNow && points.some((p) => p.isNow)) continue;
    const delay = Number.isFinite(slot.trafficDelaySeconds) ? slot.trafficDelaySeconds : null;
    points.push({
      departTimeMs: slot.departTimeMs,
      isNow: Boolean(slot.isNow),
      durationSeconds: slot.durationSeconds,
      staticDurationSeconds:
        slot.staticDurationSeconds ?? (delay == null ? null : Math.max(0, slot.durationSeconds - delay)),
    });
  }
  return points.sort((a, b) => a.departTimeMs - b.departTimeMs);
}

function isBestPoint(point, bestDepartTimeMs) {
  if (!Number.isFinite(bestDepartTimeMs)) return false;
  if (point.isNow && Math.abs(point.departTimeMs - bestDepartTimeMs) <= 90_000) return true;
  return Math.abs(point.departTimeMs - bestDepartTimeMs) < 30_000;
}

function crossesNoon(points) {
  const hours = new Set(points.map((p) => new Date(p.departTimeMs).getHours()));
  return [...hours].some((h) => h < 12) && [...hours].some((h) => h >= 12);
}

function shortLeaveLabel(ms, withMeridiem) {
  const d = new Date(ms);
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const suffix = hours >= 12 ? 'p' : 'a';
  hours = hours % 12 || 12;
  return withMeridiem ? `${hours}:${minutes}${suffix}` : `${hours}:${minutes}`;
}

function labelIndexes(points, bestDepartTimeMs) {
  const n = points.length;
  const set = new Set([0, n - 1]);
  points.forEach((point, index) => {
    if (index <= 1 || index >= n - 2) return;
    if (isBestPoint(point, bestDepartTimeMs)) set.add(index);
  });
  return set;
}

function usualPhrase(durationSeconds, staticDurationSeconds) {
  if (!Number.isFinite(staticDurationSeconds)) return '';
  const usual = Math.round(staticDurationSeconds / 60);
  const ratio = durationSeconds / staticDurationSeconds;
  if (ratio < 0.95) return ` Faster than the usual ${usual} min.`;
  if (ratio <= 1.1) return ` About the usual ${usual} min.`;
  return ` Usual ${usual} min.`;
}

/** View model for the popup histogram. Heights are relative to the slowest bar. */
export function commuteChartModel(points, { bestDepartTimeMs = null } = {}) {
  const usable = (points || []).filter((p) => Number.isFinite(p.durationSeconds) && p.durationSeconds >= 0);
  if (!usable.length) return { maxMinutes: 0, bars: [] };
  const max = Math.max(...usable.map((p) => p.durationSeconds));
  const withMeridiem = crossesNoon(usable);
  const labeled = labelIndexes(usable, bestDepartTimeMs);
  return {
    maxMinutes: Math.max(1, Math.round(max / 60)),
    bars: usable.map((point, index) => {
      const minutes = Math.round(point.durationSeconds / 60);
      const leave = point.isNow ? 'Now' : shortLeaveLabel(point.departTimeMs, withMeridiem);
      const when = point.isNow ? 'now' : formatTimeDisplay(point.departTimeMs);
      return {
        leave,
        showLabel: labeled.has(index),
        heightPct: Math.max(8, Math.round((point.durationSeconds / max) * 100)),
        band: trafficBand(point.durationSeconds, point.staticDurationSeconds),
        isBest: isBestPoint(point, bestDepartTimeMs),
        minutes,
        title: `Leave ${when}: ${minutes} min.${usualPhrase(point.durationSeconds, point.staticDurationSeconds)}`,
      };
    }),
  };
}
