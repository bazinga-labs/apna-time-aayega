import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSettings, parseBusyTimes, parseDays, parseEnv } from '../dev/testEnv.mjs';

const FULL = `
# comment
GOOGLE_MAPS_API_KEY="abc123"
HOME_LABEL=Home
HOME_ADDRESS=1 Main St #5, Pleasanton, CA
WORK_LABEL=Office
WORK_ADDRESS=2 Market St, San Francisco, CA
WINDOW_1_DAYS=Mon,Wed,Fri
WINDOW_1_START=09:00
WINDOW_1_END=10:30
WINDOW_2_START=17:00
WINDOW_2_END=18:30
WINDOW_2_ENABLED=false
ACTIVE_WINDOW=2
TRAFFIC_MODEL=TRAFFIC_AWARE
MEETING_BUFFER_MINUTES=10
AVOID_TOLLS=true
NOTIFICATIONS_ENABLED=no
LEAVE_REMINDER_ENABLED=false
LEAVE_REMINDER_LEAD_MINUTES=15
BUSY_TIMES=Standup@09:00-09:30; Review@14:00-15:00
`;

test('parseEnv reads KEY=value lines, strips quotes, skips comments, keeps "#" inside values', () => {
  const env = parseEnv(FULL);
  assert.equal(env.GOOGLE_MAPS_API_KEY, 'abc123');
  assert.equal(env.HOME_ADDRESS, '1 Main St #5, Pleasanton, CA');
  assert.equal('# comment' in env, false);
});

test('buildSettings maps every supported key into extension settings', () => {
  const s = buildSettings(parseEnv(FULL));
  assert.equal(s.googleMapsApiKey, 'abc123');
  assert.deepEqual(s.savedAddresses.map((a) => [a.id, a.label, a.address]), [
    ['addr-home', 'Home', '1 Main St #5, Pleasanton, CA'],
    ['addr-work', 'Office', '2 Market St, San Francisco, CA'],
  ]);
  assert.deepEqual(s.travelWindows[0], {
    id: 'win-1', days: [1, 3, 5], windowStart: '09:00', windowEnd: '10:30',
    originAddressId: 'addr-home', destinationAddressId: 'addr-work', enabled: true,
  });
  assert.deepEqual(s.travelWindows[1].days, [1, 2, 3, 4, 5]);
  assert.equal(s.travelWindows[1].originAddressId, 'addr-work');
  assert.equal(s.travelWindows[1].enabled, false);
  assert.equal(s.activeWindowId, 'win-2');
  assert.equal(s.routingPreference, 'TRAFFIC_AWARE');
  assert.equal(s.meetingBufferMinutes, 10);
  assert.equal(s.avoidTolls, true);
  assert.equal(s.avoidHighways, false);
  assert.equal(s.notificationsEnabled, false);
  assert.equal(s.leaveReminderEnabled, false);
  assert.equal(s.leaveReminderLeadMinutes, 15);
  assert.deepEqual(s.manualEvents.map((e) => [e.summary, e.startHHMM, e.endHHMM]), [
    ['Standup', '09:00', '09:30'],
    ['Review', '14:00', '15:00'],
  ]);
});

test('empty values fall back to the extension defaults', () => {
  const s = buildSettings(parseEnv('GOOGLE_MAPS_API_KEY=\nTRAFFIC_MODEL=\nMEETING_BUFFER_MINUTES='));
  assert.equal(s.googleMapsApiKey, '');
  assert.equal(s.routingPreference, 'TRAFFIC_AWARE_OPTIMAL');
  assert.equal(s.meetingBufferMinutes, 5);
  assert.equal(s.travelWindows.length, 2); // default windows
});

test('buildSettings reports every problem at once', () => {
  assert.throws(
    () => buildSettings(parseEnv('WINDOW_1_START=10:00\nWINDOW_1_END=09:00\nTRAFFIC_MODEL=FAST\nMEETING_BUFFER_MINUTES=99\nAVOID_TOLLS=maybe')),
    (err) =>
      /WINDOW_1_END: must be after/.test(err.message) &&
      /TRAFFIC_MODEL/.test(err.message) &&
      /MEETING_BUFFER_MINUTES/.test(err.message) &&
      /AVOID_TOLLS/.test(err.message)
  );
});

test('parseDays accepts names, numbers and keywords', () => {
  assert.deepEqual(parseDays('weekdays'), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseDays('daily'), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(parseDays('Sat, sun'), [6, 0]);
  assert.deepEqual(parseDays('1,3'), [1, 3]);
  const errors = [];
  parseDays('funday', 'X', errors);
  assert.equal(errors.length, 1);
});

test('parseBusyTimes rejects malformed entries', () => {
  const errors = [];
  assert.equal(parseBusyTimes('Lunch@12:00-11:00', errors).length, 0);
  assert.equal(errors.length, 1);
});

test('the shipped .test.env.example parses into valid settings', () => {
  const s = buildSettings(parseEnv(readFileSync(new URL('../.test.env.example', import.meta.url), 'utf8')));
  assert.equal(s.travelWindows.length, 2);
  assert.equal(s.activeWindowId, 'win-1');
});
