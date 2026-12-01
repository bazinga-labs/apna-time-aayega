import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReminderNotification,
  clampLeadMinutes,
  isReminderStale,
  planLeaveReminder,
} from '../src/lib/reminder.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/lib/storage.js';

const MIN = 60_000;
const NOW = Date.parse('2026-11-30T08:00:00');
const slot = (minutesFromNow, extra = {}) => ({
  label: '9:15 AM',
  departTimeMs: NOW + minutesFromNow * MIN,
  durationSeconds: 1680,
  arriveTimeMs: NOW + (minutesFromNow + 28) * MIN,
  trafficDelaySeconds: 300,
  hasConflict: false,
  ...extra,
});

test('the reminder is planned lead minutes before the best departure', () => {
  const plan = planLeaveReminder({ analysis: { bestSlot: slot(75) }, leadMinutes: 10, nowMs: NOW });
  assert.equal(plan.when, NOW + 65 * MIN);
  assert.equal(plan.departTimeMs, NOW + 75 * MIN);
});

test('no reminder when there is no best slot or it would fire within a minute or in the past', () => {
  assert.equal(planLeaveReminder({ analysis: null, nowMs: NOW }), null);
  assert.equal(planLeaveReminder({ analysis: { bestSlot: null }, nowMs: NOW }), null);
  assert.equal(planLeaveReminder({ analysis: { bestSlot: slot(10) }, leadMinutes: 10, nowMs: NOW }), null);
  assert.equal(planLeaveReminder({ analysis: { bestSlot: slot(-5) }, leadMinutes: 0, nowMs: NOW }), null);
  assert.ok(planLeaveReminder({ analysis: { bestSlot: slot(12) }, leadMinutes: 10, nowMs: NOW }));
});

test('clampLeadMinutes keeps the lead between 0 and 60 and defaults bad input', () => {
  assert.equal(clampLeadMinutes('15'), 15);
  assert.equal(clampLeadMinutes(-3), 0);
  assert.equal(clampLeadMinutes(500), 60);
  assert.equal(clampLeadMinutes('abc'), 10);
});

test('a reminder that fires long after the planned departure is stale', () => {
  const planned = { bestSlot: slot(0) };
  assert.equal(isReminderStale({ planned, nowMs: NOW + 5 * MIN }), false);
  assert.equal(isReminderStale({ planned, nowMs: NOW + 20 * MIN }), true);
  assert.equal(isReminderStale({ planned: null, nowMs: NOW }), true);
});

test('notification says how long until departure and includes drive time and arrival', () => {
  const planned = { bestSlot: slot(10) };
  const n = buildReminderNotification({ windowName: 'Home → Office', planned, fresh: planned, nowMs: NOW });
  assert.equal(n.title, 'Home → Office: leave in 10 min (9:15 AM)');
  assert.match(n.message, /28 min drive, arrive ~/);
  assert.match(n.message, /\+5m traffic/);
  assert.doesNotMatch(n.message, /Traffic changed/);
});

test('notification says "now" when departure time has arrived', () => {
  const planned = { bestSlot: slot(0) };
  const n = buildReminderNotification({ windowName: 'W', planned, fresh: planned, nowMs: NOW });
  assert.equal(n.title, 'W: time to leave now');
});

test('notification reports when fresh traffic moved the best time', () => {
  const planned = { bestSlot: slot(10) };
  const fresh = { bestSlot: slot(25, { label: '9:30 AM' }) };
  const n = buildReminderNotification({ windowName: 'W', planned, fresh, nowMs: NOW });
  assert.match(n.title, /leave in 25 min \(9:30 AM\)/);
  assert.match(n.message, /Traffic changed: best time is now 9:30 AM \(was 9:15 AM\)/);
});

test('notification falls back to the planned slot when the re-check failed', () => {
  const planned = { bestSlot: slot(10) };
  const n = buildReminderNotification({ windowName: 'W', planned, fresh: null, nowMs: NOW });
  assert.match(n.title, /leave in 10 min/);
  assert.equal(buildReminderNotification({ windowName: 'W', planned: null, fresh: null, nowMs: NOW }), null);
});

test('reminder settings default to on with a 10 minute lead and survive normalization', () => {
  assert.equal(DEFAULT_SETTINGS.leaveReminderEnabled, true);
  assert.equal(DEFAULT_SETTINGS.leaveReminderLeadMinutes, 10);
  const s = normalizeSettings({ leaveReminderEnabled: false, leaveReminderLeadMinutes: 20 });
  assert.equal(s.leaveReminderEnabled, false);
  assert.equal(s.leaveReminderLeadMinutes, 20);
});
