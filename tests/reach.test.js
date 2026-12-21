import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RECENT_TIMES,
  buildTimeSuggestions,
  evaluateReachTrip,
  flaggedAddressLabel,
  parseArriveTime,
  reachAddressIssue,
  reachDayOptions,
  reachDepartureTimes,
  reachDestinationOptions,
  reachResultText,
  reachSourceOptions,
  rememberArriveTime,
  resolveReachAddress,
} from '../src/lib/reach.js';
import { normalizeReachPrefs, normalizeSettings } from '../src/lib/storage.js';
import { formatClockTime } from '../src/lib/time.js';

const MIN = 60_000;
const NOW = new Date(2026, 11, 2, 8, 0, 0); // 8:00 AM local

const settings = normalizeSettings({
  googleMapsApiKey: 'k',
  savedAddresses: [
    { id: 'addr-home', label: 'Home', address: '1 Main St' },
    { id: 'addr-work', label: 'Office', address: '2 Market St' },
  ],
});

test('parseArriveTime accepts common ways of typing a time', () => {
  assert.equal(parseArriveTime('9'), '09:00');
  assert.equal(parseArriveTime('9:30'), '09:30');
  assert.equal(parseArriveTime('930'), '09:30');
  assert.equal(parseArriveTime('9.30'), '09:30');
  assert.equal(parseArriveTime('9:30 am'), '09:30');
  assert.equal(parseArriveTime('9:30 PM'), '21:30');
  assert.equal(parseArriveTime('12am'), '00:00');
  assert.equal(parseArriveTime('12 p.m.'), '12:00');
  assert.equal(parseArriveTime('17:45'), '17:45');
  assert.equal(parseArriveTime(formatClockTime('18:15')), '18:15');
});

test('parseArriveTime rejects nonsense', () => {
  for (const bad of ['', 'abc', '25:00', '9:75', '13pm', '0am', '9:3']) {
    assert.equal(parseArriveTime(bad), null, bad);
  }
});

test('suggestions are every 15 minutes from the next quarter hour, only later today', () => {
  const s = buildTimeSuggestions({ now: new Date(2026, 11, 2, 22, 50) });
  assert.deepEqual(s.map((x) => x.hhmm), ['23:00', '23:15', '23:30', '23:45']);
  assert.ok(s.every((x) => !x.recent));
  assert.equal(s[0].label, formatClockTime('23:00'));
});

test('recent times come first, marked, without duplicates, and past ones are hidden', () => {
  const s = buildTimeSuggestions({ now: NOW, recent: ['09:10', '07:00', '08:30'] });
  assert.deepEqual(s.slice(0, 3).map((x) => [x.hhmm, x.recent]), [
    ['09:10', true],
    ['08:30', true],
    ['08:15', false],
  ]);
  assert.equal(s.filter((x) => x.hhmm === '08:30').length, 1);
  assert.ok(!s.some((x) => x.hhmm === '07:00'));
});

test('tomorrow suggestions cover the whole day, including times already past today', () => {
  const s = buildTimeSuggestions({ now: new Date(2026, 11, 2, 22, 50), day: 'tomorrow' });
  assert.equal(s[0].hhmm, '00:00');
  assert.equal(s.at(-1).hhmm, '23:45');
  assert.ok(s.some((x) => x.hhmm === '09:00'));
  const recent = buildTimeSuggestions({ now: NOW, day: 'tomorrow', recent: ['07:00', '09:10'] });
  assert.deepEqual(recent.slice(0, 2).map((x) => [x.hhmm, x.recent]), [
    ['07:00', true],
    ['09:10', true],
  ]);
});

test('suggestions filter by what was typed', () => {
  const nine = buildTimeSuggestions({ now: NOW, query: '9' }).map((x) => x.hhmm);
  assert.deepEqual(nine, ['09:00', '09:15', '09:30', '09:45', '21:00', '21:15', '21:30', '21:45']);
  assert.deepEqual(buildTimeSuggestions({ now: NOW, query: '9:3' }).map((x) => x.hhmm), ['09:30', '21:30']);
  assert.deepEqual(buildTimeSuggestions({ now: NOW, query: '17' }).map((x) => x.hhmm), ['17:00', '17:15', '17:30', '17:45']);
  assert.deepEqual(buildTimeSuggestions({ now: NOW, query: '9:30p' }).map((x) => x.hhmm), ['21:30']);
});

test('rememberArriveTime puts the latest first and keeps a few', () => {
  assert.deepEqual(rememberArriveTime(['09:00', '17:30'], '17:30'), ['17:30', '09:00']);
  const many = ['01:00', '02:00', '03:00', '04:00', '05:00'];
  const next = rememberArriveTime(many, '06:00');
  assert.equal(next.length, MAX_RECENT_TIMES);
  assert.equal(next[0], '06:00');
  assert.ok(!next.includes('05:00'));
});

test('source options: Current Location, or Office when going Home and Home when going to Work', () => {
  assert.deepEqual(reachSourceOptions(settings, 'home').map((o) => o.label), ['Current Location', 'Office']);
  assert.deepEqual(reachSourceOptions(settings, 'work').map((o) => o.label), ['Current Location', 'Home']);
  assert.deepEqual(reachDestinationOptions(settings).map((o) => [o.value, o.label, o.issue]), [
    ['home', 'Home', null],
    ['work', 'Work', null],
  ]);
  assert.deepEqual(reachDayOptions().map((o) => [o.value, o.label]), [
    ['today', 'today'],
    ['tomorrow', 'tomorrow'],
  ]);
});

test('a missing or invalid Home or Office address is flagged in both dropdowns', () => {
  const empty = normalizeSettings({
    savedAddresses: [
      { id: 'addr-home', label: 'Home', address: '' },
      { id: 'addr-work', label: 'Office', address: '   ' },
    ],
  });
  assert.equal(reachAddressIssue(empty.savedAddresses[0]), 'missing');
  assert.deepEqual(reachDestinationOptions(empty).map((o) => o.label), ['Home — no address', 'Work — no address']);
  assert.deepEqual(reachSourceOptions(empty, 'home').map((o) => [o.label, o.issue]), [
    ['Current Location', null],
    ['Office — no address', 'missing'],
  ]);

  const junk = normalizeSettings({
    savedAddresses: [
      { id: 'addr-home', label: 'Home', address: '??' },
      { id: 'addr-work', label: 'Office', address: '2 Market St', placeId: 'ChIJok' },
    ],
  });
  assert.equal(reachAddressIssue(junk.savedAddresses[0]), 'invalid');
  assert.equal(reachAddressIssue(junk.savedAddresses[1]), null);
  assert.equal(reachAddressIssue({ address: '', latLng: { latitude: 1, longitude: 2 } }), null);
  assert.equal(flaggedAddressLabel('Home', 'invalid'), 'Home — invalid address');
  assert.deepEqual(reachDestinationOptions(junk).map((o) => [o.label, o.issue]), [
    ['Home — invalid address', 'invalid'],
    ['Work', null],
  ]);
  assert.equal(reachSourceOptions(junk, 'work')[1].label, 'Home — invalid address');
});

test('Home and Work resolve to the default entries, else by label', () => {
  assert.equal(resolveReachAddress(settings, 'work').address, '2 Market St');
  const relabeled = normalizeSettings({
    savedAddresses: [
      { id: 'a1', label: 'My Work', address: 'W' },
      { id: 'a2', label: 'home sweet home', address: 'H' },
    ],
  });
  assert.equal(resolveReachAddress(relabeled, 'work').address, 'W');
  assert.equal(resolveReachAddress(relabeled, 'home').address, 'H');
});

test('departures are sampled on the quarter hour before the arrival time, never in the past', () => {
  const arriveByMs = new Date(2026, 11, 2, 9, 0).getTime();
  const times = reachDepartureTimes({ arriveByMs, estimateSeconds: 30 * 60, nowMs: NOW.getTime() });
  const hhmm = times.map((t) => new Date(t).toTimeString().slice(0, 5));
  // 0.6x..1.5x of 30 min plus 30 min slack: 7:45 to 8:42, so 8:00 is dropped as "now".
  assert.deepEqual(hhmm, ['08:15', '08:30']);
  assert.equal(reachDepartureTimes({ arriveByMs, estimateSeconds: 50 * 60, nowMs: arriveByMs }).length, 0);
});

/** Drive time grows 1 min for every 5 min after 8:00, from 20 min. */
function fakeRoutes(calls = []) {
  return async ({ departureTimeIso, originWaypoint }) => {
    calls.push({ departureTimeIso, originWaypoint });
    const t = departureTimeIso ? new Date(departureTimeIso) : NOW;
    const minsAfter8 = t.getHours() * 60 + t.getMinutes() - 8 * 60;
    const durationSeconds = (20 + Math.max(0, minsAfter8) / 5) * 60;
    return { durationSeconds, trafficDelaySeconds: 0, routeDescription: 'I-680' };
  };
}

test('the best time is the latest departure that still arrives on time', async () => {
  const calls = [];
  const a = await evaluateReachTrip({
    settings,
    trip: { destination: 'work', arriveBy: '9:00 AM', source: 'address' },
    now: NOW,
    routeFetcher: fakeRoutes(calls),
  });
  // 8:30 takes 26 min (arrive 8:56); 8:45 takes 29 min (arrive 9:14, late).
  assert.equal(new Date(a.bestSlot.departTimeMs).toTimeString().slice(0, 5), '08:30');
  assert.equal(a.bestSlot.durationSeconds, 26 * 60);
  assert.equal(a.fastestSlot.isNow, true);
  assert.equal(a.windowName, 'Home → Work');
  assert.equal(a.trip.arriveBy, '09:00');
  assert.equal(a.chart[0].isNow, true);
  assert.equal(a.chart.at(-1).departTimeMs, a.arriveByMs);
  assert.equal(calls[0].departureTimeIso, null, 'the first call is the live "now" estimate');
  assert.deepEqual(calls[0].originWaypoint, { address: '1 Main St' });
  assert.match(reachResultText(a), /^Leave by 8:30\sAM: 26 min drive, arrive ~8:56\sAM\./);
});

test('leaving now is the answer when no later slot is on time; late when even now is too late', async () => {
  const soon = await evaluateReachTrip({
    settings,
    trip: { destination: 'home', arriveBy: '08:25', source: 'address' },
    now: NOW,
    routeFetcher: fakeRoutes(),
  });
  assert.equal(soon.bestSlot.isNow, true);
  assert.equal(soon.windowName, 'Office → Home');
  assert.match(reachResultText(soon), /^Leave now: 20 min drive/);

  const late = await evaluateReachTrip({
    settings,
    trip: { destination: 'home', arriveBy: '08:10', source: 'address' },
    now: NOW,
    routeFetcher: fakeRoutes(),
  });
  assert.equal(late.bestSlot, null);
  assert.match(reachResultText(late), /^Leaving now arrives ~8:20\sAM, 10 min late\./);
});

test('current location is used as the origin', async () => {
  const calls = [];
  const a = await evaluateReachTrip({
    settings,
    trip: { destination: 'work', arriveBy: '09:00', source: 'current', originLatLng: { latitude: 37.5, longitude: -122 } },
    now: NOW,
    routeFetcher: fakeRoutes(calls),
  });
  assert.deepEqual(calls[0].originWaypoint, { location: { latLng: { latitude: 37.5, longitude: -122 } } });
  assert.equal(a.windowName, 'Current location → Work');
  await assert.rejects(
    evaluateReachTrip({ settings, trip: { destination: 'work', arriveBy: '09:00', source: 'current' }, now: NOW, routeFetcher: fakeRoutes() }),
    /Current location is unavailable/
  );
});

test('tomorrow uses the next calendar day, so a morning time already past today still works', async () => {
  const a = await evaluateReachTrip({
    settings,
    trip: { destination: 'work', day: 'tomorrow', arriveBy: '09:00', source: 'address' },
    now: NOW,
    routeFetcher: fakeRoutes(),
  });
  assert.equal(a.trip.day, 'tomorrow');
  assert.equal(new Date(a.arriveByMs).getDate(), 3);
  assert.equal(new Date(a.arriveByMs).getHours(), 9);
  assert.equal(a.bestSlot.isNow, false);
  assert.equal(new Date(a.bestSlot.departTimeMs).getDate(), 3);
  assert.equal(new Date(a.bestSlot.departTimeMs).toTimeString().slice(0, 5), '08:30');
  assert.ok(a.slots.every((slot) => !slot.isNow));
});

test('a time already passed, a bad time, or a missing address is rejected', async () => {
  const run = (trip, s = settings) => evaluateReachTrip({ settings: s, trip, now: NOW, routeFetcher: fakeRoutes() });
  await assert.rejects(run({ destination: 'work', arriveBy: '07:30', source: 'address' }), /already passed today/);
  await assert.rejects(run({ destination: 'work', arriveBy: 'soon', source: 'address' }), /Enter an arrival time/);
  const noWork = normalizeSettings({ ...settings, savedAddresses: [settings.savedAddresses[0], { id: 'addr-work', label: 'Office', address: '' }] });
  await assert.rejects(run({ destination: 'work', arriveBy: '09:00', source: 'address' }, noWork), /Add your Work address/);
  const badHome = normalizeSettings({
    ...settings,
    savedAddresses: [
      { id: 'addr-home', label: 'Home', address: 'x' },
      settings.savedAddresses[1],
    ],
  });
  await assert.rejects(run({ destination: 'work', arriveBy: '09:00', source: 'address' }, badHome), /Home address looks invalid/);
});

test('reach prefs default to Work today from the other address, no reminder, no recent times', () => {
  assert.deepEqual(normalizeReachPrefs(undefined), {
    destination: 'work',
    day: 'today',
    source: 'address',
    remind: false,
    recentTimes: [],
  });
  assert.deepEqual(
    normalizeReachPrefs({ destination: 'home', day: 'tomorrow', source: 'current', remind: true, recentTimes: ['09:00', 4] }),
    {
      destination: 'home',
      day: 'tomorrow',
      source: 'current',
      remind: true,
      recentTimes: ['09:00'],
    }
  );
  assert.equal(normalizeReachPrefs({ day: 'later' }).day, 'today');
});
